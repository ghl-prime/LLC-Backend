/**
 * Moves the SEO images (media library folder website-images/seo-images) out of the media library into the website's
 * own public folder, so og:image / Twitter / JSON-LD images are served from the site's domain:
 *
 *   1. npm run media:seo-to-website -- --download
 *        copies every file to LLC-Frontend/public/images/seo/<name> (no database change). Commit and deploy the
 *        frontend after this.
 *   2. npm run media:seo-to-website -- --site=https://<live website> --dry
 *   3. npm run media:seo-to-website -- --site=https://<live website>
 *        checks the files are live on --site, rewrites every reference (GHL or /uploads URL → /images/seo/<name>),
 *        then deletes the library records and their stored copies.
 *
 *   --public=<dir>   website public folder (default ../LLC-Frontend/public)
 *
 * The folder itself stays: admin uploads into it are stored locally from now on (see storage-settings).
 * Names are derived from the record, so steps 1 and 3 agree without any state in between.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import mongoose from 'mongoose';

import { env } from '@/config/env.js';
import { ensureSrvResolution } from '@/config/srv-dns.js';
import { escapeRegex } from '@/core/utils/text.js';
import { Upload } from '@/modules/media/media.model.js';
import { storageSettingsService } from '@/modules/storage-settings/storage-settings.service.js';
import { publicUrl, uploadRoot } from '@/services/storage/storage.js';

const SEO_FOLDER = 'website-images/seo-images';
const PUBLIC_PREFIX = '/images/seo/';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const dry = process.argv.includes('--dry');
const download = process.argv.includes('--download');
const site = arg('site')?.replace(/\/+$/, '');
const publicDir = path.resolve(process.cwd(), arg('public') ?? '../LLC-Frontend/public');
const targetDir = path.join(publicDir, ...PUBLIC_PREFIX.split('/').filter(Boolean));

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

interface SeoUpload {
  _id: mongoose.Types.ObjectId;
  filename: string;
  url: string;
  storageDriver?: string;
  storageKey?: string;
}

/** `seo-Rectangle-5-1.webp` → `rectangle-5-1.webp`; duplicates (names cut to the same prefix) get `-2`, `-3`, ... */
const publicNames = (uploads: SeoUpload[]): Map<string, string> => {
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const upload of uploads) {
    const base = upload.filename.toLowerCase().replace(/^seo-/, '').replace(/[^a-z0-9._-]/g, '-');
    const ext = path.extname(base);
    let name = base;
    for (let i = 2; used.has(name); i += 1) name = `${base.slice(0, base.length - ext.length)}-${i}${ext}`;
    used.add(name);
    names.set(String(upload._id), name);
  }
  return names;
};

const readBytes = async (upload: SeoUpload): Promise<Buffer> => {
  if (upload.storageDriver !== 'ghl') {
    return readFile(path.resolve(uploadRoot, ...String(upload.storageKey || upload.filename).split('/')));
  }
  const response = await fetch(upload.url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} reading ${upload.url}`);
  return Buffer.from(await response.arrayBuffer());
};

type Json = unknown;
const walk = (value: Json, replace: (s: string) => string): Json => {
  if (typeof value === 'string') return replace(value);
  if (Array.isArray(value)) return value.map((v) => walk(v, replace));
  if (value && typeof value === 'object' && value.constructor?.name === 'Object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, replace)]));
  }
  return value;
};

async function main() {
  if (!download && !site) throw new Error('Pass --download (step 1) or --site=https://<live website> (step 3)');
  await ensureSrvResolution(env.DATABASE_URI, env.DNS_FALLBACK_SERVERS);
  await mongoose.connect(env.DATABASE_URI, {
    ...(env.DB_NAME ? { dbName: env.DB_NAME } : {}),
    serverSelectionTimeoutMS: 15_000,
  });
  console.log(`Connected to "${mongoose.connection.name}"${dry ? ' (dry run)' : ''}`);
  const db = mongoose.connection.db!;

  const uploads = (await Upload.collection
    .find({ folder: SEO_FOLDER })
    .sort({ _id: 1 })
    .toArray()) as unknown as SeoUpload[];
  const names = publicNames(uploads);
  console.log(`${uploads.length} SEO image(s) in "${SEO_FOLDER}"`);

  if (download) {
    await mkdir(targetDir, { recursive: true });
    for (const upload of uploads) {
      await writeFile(path.join(targetDir, names.get(String(upload._id))!), await readBytes(upload));
    }
    console.log(`Copied ${uploads.length} file(s) to ${targetDir}. Commit and deploy the website, then run step 3.`);
    await mongoose.disconnect();
    return;
  }

  // Every file must already be served by the live website before content points at it.
  const notLive: string[] = [];
  for (const upload of uploads) {
    const url = `${site}${PUBLIC_PREFIX}${names.get(String(upload._id))}`;
    const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!response?.ok) notLive.push(url);
  }
  if (notLive.length) {
    console.log(`${notLive.length} file(s) are not live on ${site} yet, nothing changed. First missing: ${notLive[0]}`);
    await mongoose.disconnect();
    process.exit(1);
  }

  // Old URL forms of each file → its website path.
  const replacements = new Map<string, string>();
  for (const upload of uploads) {
    const target = `${PUBLIC_PREFIX}${names.get(String(upload._id))}`;
    replacements.set(upload.url, target);
    if (upload.url.startsWith('/uploads/')) replacements.set(publicUrl(upload.url), target);
  }
  const pattern = replacements.size
    ? new RegExp([...replacements.keys()].sort((a, b) => b.length - a.length).map(escapeRegex).join('|'), 'g')
    : null;
  for (const name of CONTENT_COLLECTIONS) {
    if (!pattern) break;
    const collection = db.collection(name);
    let docs = 0;
    let refs = 0;
    for await (const doc of collection.find({})) {
      let hits = 0;
      const { _id, ...rest } = doc;
      const next = walk(rest, (s) =>
        s.replace(pattern, (match) => {
          hits += 1;
          return replacements.get(match) ?? match;
        }),
      ) as Record<string, unknown>;
      if (!hits) continue;
      docs += 1;
      refs += hits;
      if (!dry) await collection.updateOne({ _id }, { $set: next });
    }
    if (docs) console.log(`  ${name}: ${refs} reference(s) in ${docs} document(s)${dry ? ' would be' : ''} updated`);
  }

  if (!dry) {
    for (const upload of uploads) {
      await storageSettingsService
        .driverFor(upload.storageDriver)
        .remove(upload.storageKey || upload.filename)
        .catch((error: Error) => console.log(`  could not delete stored copy of ${upload.filename}: ${error.message}`));
      await Upload.collection.deleteOne({ _id: upload._id });
    }
  }
  console.log(`${dry ? 'Would remove' : 'Removed'} ${uploads.length} library record(s) and their stored copies`);
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  console.error(error);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
