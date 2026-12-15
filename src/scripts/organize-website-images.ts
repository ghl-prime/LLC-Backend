/**
 * Puts the website's images into the media library, stored in GoHighLevel, under one folder tree:
 *
 *   website-images/
 *     gallery-images/    photos (and video posters) used by the Gallery
 *     web-page-images/   images used by pages, courses, categories, blog posts, testimonials, site settings
 *     seo-images/        social / JSON-LD images used only by SEO rows (and the earlier "seo-images" imports)
 *
 *   npm run media:organize -- --dry                      report only
 *   npm run media:organize                               apply
 *   ... -- --public=../LLC-Frontend/public               where the website's /images files live (this is the default)
 *
 * - `/images/...` paths referenced from content are read from the frontend's public folder, uploaded into their GHL
 *   folder and added to the library; every reference is rewritten to the GHL URL (gallery items are also linked to
 *   their library record). An image used by the gallery goes to gallery-images; one used only by SEO rows goes to
 *   seo-images; everything else to web-page-images.
 * - Uploads in the old "seo-images" folder are re-uploaded into website-images/seo-images (GHL cannot move files),
 *   references are rewritten and the old GHL copies deleted.
 * - Images that only appear in the frontend code (not in the database) are not touched.
 * Safe to run again: images already in the library are reused.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import mongoose from 'mongoose';

import { env } from '@/config/env.js';
import { ensureSrvResolution } from '@/config/srv-dns.js';
import { escapeRegex } from '@/core/utils/text.js';
import { Folder, Upload } from '@/modules/media/media.model.js';
import { ghlConfigured, ghlDriver } from '@/services/storage/ghl.js';

const dry = process.argv.includes('--dry');
const publicDir = path.resolve(
  process.cwd(),
  process.argv.find((a) => a.startsWith('--public='))?.slice('--public='.length) ?? '../LLC-Frontend/public',
);

const ROOT = 'website-images';
const FOLDERS = {
  gallery: `${ROOT}/gallery-images`,
  page: `${ROOT}/web-page-images`,
  seo: `${ROOT}/seo-images`,
} as const;
const OLD_SEO_FOLDER = 'seo-images';

const CONTENT_COLLECTIONS = [
  'courses',
  'coursecategories',
  'blogs',
  'testimonials',
  'galleryitems',
  'pageseos',
  'pages',
  'sitesettings',
  'navigations',
];

const MIME: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
};

type Replace = (text: string, hit: { count: number }) => string;

const walk = (value: unknown, replace: Replace, hit: { count: number }): unknown => {
  if (typeof value === 'string') return replace(value, hit);
  if (Array.isArray(value)) return value.map((item) => walk(item, replace, hit));
  if (value && typeof value === 'object' && value.constructor?.name === 'Object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, replace, hit)]));
  }
  return value;
};

/** `/images/...` paths in a string, not preceded by a host (`https://site/images/...` is someone else's file). */
const IMAGE_PATH = /(?<![\w.:/-])\/images\/[\w./-]+\.(?:webp|png|jpe?g|gif|svg|avif|ico)(?![\w.-])/gi;

const libraryName = (imagePath: string) => imagePath.replace(/^\/images\//, '').split('/').join('-');

async function ensureFolders() {
  const paths = [ROOT, ...Object.values(FOLDERS)];
  for (const p of paths) {
    const parts = p.split('/');
    await Folder.updateOne(
      { path: p },
      { $setOnInsert: { path: p, name: parts.at(-1), parent: parts.slice(0, -1).join('/') } },
      { upsert: true },
    );
  }
}

async function main() {
  if (!ghlConfigured()) throw new Error('Set GHL_PIT_TOKEN and GHL_LOCATION_ID in .env first');
  await ensureSrvResolution(env.DATABASE_URI, env.DNS_FALLBACK_SERVERS);
  await mongoose.connect(env.DATABASE_URI, {
    ...(env.DB_NAME ? { dbName: env.DB_NAME } : {}),
    serverSelectionTimeoutMS: 15_000,
  });
  console.log(`Connected to "${mongoose.connection.name}"${dry ? ' (dry run)' : ''}; website files: ${publicDir}`);
  const db = mongoose.connection.db!;
  const ghl = ghlDriver();
  if (!dry) await ensureFolders();

  // 1. Which collections use which /images path.
  const usedIn = new Map<string, Set<string>>();
  for (const name of CONTENT_COLLECTIONS) {
    for await (const doc of db.collection(name).find({})) {
      for (const match of JSON.stringify(doc).matchAll(IMAGE_PATH)) {
        const set = usedIn.get(match[0]) ?? new Set<string>();
        set.add(name);
        usedIn.set(match[0], set);
      }
    }
  }
  const category = (collections: Set<string>): keyof typeof FOLDERS =>
    collections.has('galleryitems') ? 'gallery' : [...collections].every((c) => c === 'pageseos') ? 'seo' : 'page';

  // 2. Upload each website image into its folder (or reuse the library record from an earlier run).
  const urlFor = new Map<string, { url: string; id?: mongoose.Types.ObjectId }>();
  const missing: string[] = [];
  const failed: string[] = [];
  const counts = { gallery: 0, page: 0, seo: 0, reused: 0 };
  for (const [imagePath, collections] of usedIn) {
    const cat = category(collections);
    const existing = await Upload.collection.findOne({ originalName: imagePath, folder: { $regex: `^${ROOT}/` } });
    if (existing) {
      urlFor.set(imagePath, { url: String(existing.url), id: existing._id });
      counts.reused += 1;
      continue;
    }
    const file = path.join(publicDir, ...imagePath.split('/').filter(Boolean));
    const buffer = await readFile(file).catch(() => null);
    if (!buffer) {
      missing.push(imagePath);
      continue;
    }
    counts[cat] += 1;
    if (dry) {
      urlFor.set(imagePath, { url: `<ghl:${FOLDERS[cat]}/${libraryName(imagePath)}>` });
      continue;
    }
    const filename = libraryName(imagePath);
    const mimetype = MIME[path.extname(filename).slice(1).toLowerCase()] ?? 'application/octet-stream';
    try {
      const stored = await ghl.put({ buffer, filename, mimetype, dir: FOLDERS[cat] });
      const { insertedId } = await Upload.collection.insertOne({
        filename,
        originalName: imagePath,
        url: stored.url,
        mimetype,
        size: buffer.length,
        originalSize: buffer.length,
        originalMimetype: mimetype,
        alt: '',
        folder: FOLDERS[cat],
        storageDriver: 'ghl',
        storageKey: stored.key,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      urlFor.set(imagePath, { url: stored.url, id: insertedId });
    } catch (error) {
      failed.push(`${imagePath}: ${(error as Error).message}`);
    }
  }
  console.log(
    `Website images: ${usedIn.size} referenced; ${dry ? 'would upload' : 'uploaded'} gallery ${counts.gallery}, ` +
      `web pages ${counts.page}, seo ${counts.seo}; reused ${counts.reused}; missing ${missing.length}; failed ${failed.length}`,
  );

  // 3. Old "seo-images" uploads: re-upload into website-images/seo-images.
  const oldSeo = await Upload.collection.find({ folder: OLD_SEO_FOLDER }).toArray();
  const seoMoves: { from: string; to: string; oldKey: string; oldDriver: string }[] = [];
  for (const upload of oldSeo) {
    if (dry) {
      seoMoves.push({ from: String(upload.url), to: `<ghl:${FOLDERS.seo}/${upload.filename}>`, oldKey: '', oldDriver: '' });
      continue;
    }
    try {
      const response = await fetch(String(upload.url), { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status} reading ${upload.url}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const stored = await ghl.put({
        buffer,
        filename: String(upload.filename),
        mimetype: String(upload.mimetype),
        dir: FOLDERS.seo,
      });
      await Upload.collection.updateOne(
        { _id: upload._id },
        { $set: { url: stored.url, storageDriver: 'ghl', storageKey: stored.key, folder: FOLDERS.seo, updatedAt: new Date() } },
      );
      seoMoves.push({
        from: String(upload.url),
        to: stored.url,
        oldKey: String(upload.storageKey ?? ''),
        oldDriver: String(upload.storageDriver ?? ''),
      });
    } catch (error) {
      failed.push(`${upload.filename}: ${(error as Error).message}`);
    }
  }
  console.log(`SEO images: ${dry ? 'would move' : 'moved'} ${seoMoves.length} of ${oldSeo.length} into ${FOLDERS.seo}`);

  // 3b. Resume after an interrupted run: content may still hold the old GHL URL of a file that was already re-uploaded
  // (same filename, new file id). Map those to the current record and delete the old copy afterwards.
  const current = await Upload.collection
    .find({ storageDriver: 'ghl' })
    .project<{ url: string; size: number }>({ url: 1, size: 1 })
    .toArray();
  const currentUrls = new Set(current.map((u) => u.url));
  // GHL lowercases the name in its URLs, so match on the URL's last segment. Long names cut to the same prefix can
  // collide; those are told apart by the old file's size.
  const byName = new Map<string, { url: string; size: number }[]>();
  for (const u of current) {
    const name = decodeURIComponent(u.url.split('/').pop() ?? '').toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), u]);
  }
  const pick = async (oldUrl: string, name: string): Promise<string | undefined> => {
    const candidates = byName.get(name) ?? [];
    if (candidates.length <= 1) return candidates[0]?.url;
    const head = await fetch(oldUrl, { method: 'HEAD', signal: AbortSignal.timeout(30_000) }).catch(() => null);
    const size = Number(head?.headers.get('content-length') ?? NaN);
    return candidates.find((c) => c.size === size)?.url;
  };
  const knownFrom = new Set(seoMoves.map((m) => m.from));
  const GHL_URL = /https:\/\/files\.leadconnectorhq\.com\/file\/([\w-]+)\/([\w.%-]+)/g;
  let resumed = 0;
  const unmapped = new Set<string>();
  for (const name of CONTENT_COLLECTIONS) {
    for await (const doc of db.collection(name).find({})) {
      for (const [url, fileId = '', filename = ''] of JSON.stringify(doc).matchAll(GHL_URL)) {
        if (currentUrls.has(url) || knownFrom.has(url)) continue;
        const target = await pick(url, decodeURIComponent(filename).toLowerCase());
        if (!target) {
          unmapped.add(url);
          continue;
        }
        knownFrom.add(url);
        seoMoves.push({ from: url, to: target, oldKey: fileId, oldDriver: 'ghl' });
        resumed += 1;
      }
    }
  }
  if (resumed) console.log(`Outdated GHL URLs from an earlier run: ${resumed} mapped to their current copy`);
  if (unmapped.size) console.log(`GHL URLs with no library record (left as they are): ${[...unmapped].join(', ')}`);

  // 4. Rewrite references.
  const seoMap = new Map(seoMoves.map((m) => [m.from, m.to]));
  const seoPattern = seoMap.size
    ? new RegExp([...seoMap.keys()].map(escapeRegex).join('|'), 'g')
    : null;
  const replace: Replace = (text, hit) => {
    let out = text.replace(IMAGE_PATH, (match) => {
      const target = urlFor.get(match);
      if (!target) return match;
      hit.count += 1;
      return target.url;
    });
    if (seoPattern) {
      out = out.replace(seoPattern, (match) => {
        hit.count += 1;
        return seoMap.get(match) ?? match;
      });
    }
    return out;
  };
  for (const name of CONTENT_COLLECTIONS) {
    const collection = db.collection(name);
    let docs = 0;
    let refs = 0;
    for await (const doc of collection.find({})) {
      const hit = { count: 0 };
      const { _id, ...rest } = doc;
      const next = walk(rest, replace, hit) as Record<string, unknown>;
      if (!hit.count) continue;
      docs += 1;
      refs += hit.count;
      if (name === 'galleryitems' && !rest.upload && typeof rest.src === 'string') {
        const linked = urlFor.get(rest.src)?.id;
        if (linked) next.upload = linked;
      }
      if (!dry) await collection.updateOne({ _id }, { $set: next });
    }
    if (docs) console.log(`  ${name}: ${refs} reference(s) in ${docs} document(s)${dry ? ' would be' : ''} updated`);
  }

  // 5. Remove the old SEO copies from GHL and the empty old folder.
  if (!dry) {
    for (const move of seoMoves) {
      if (move.oldDriver === 'ghl' && move.oldKey) await ghl.remove(move.oldKey).catch(() => undefined);
    }
    if (!(await Upload.collection.countDocuments({ folder: OLD_SEO_FOLDER }))) {
      await Folder.deleteOne({ path: OLD_SEO_FOLDER });
    }
  }

  if (missing.length) {
    console.log('\nReferenced but not found in the website files (left as they are):');
    for (const p of missing) console.log(`  - ${p}`);
  }
  if (failed.length) {
    console.log('\nFailed (left as they are):');
    for (const f of failed) console.log(`  - ${f}`);
  }
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  console.error(error);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
