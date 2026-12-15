/**
 * Moves media-library files stored on local disk to GoHighLevel media storage and points content at the new URLs:
 *   npm run media:migrate-ghl -- --dry     report only
 *   npm run media:migrate-ghl              apply
 *   ... -- --from=https://api.example.com  also fetch files missing locally from that API origin (e.g. production)
 *
 * - For every upload with storageDriver "local": reads UPLOAD_DIR/<storageKey>; if the file is missing locally, tries
 *   PUBLIC_API_URL/uploads/<storageKey> and then each --from origin. Uploads it to GoHighLevel and updates url / storageDriver / storageKey.
 * - Rewrites references in content collections: any `/uploads/<key>` string, with or without a host in front
 *   (PUBLIC_API_URL, localhost, ...), becomes the GoHighLevel URL. Blog HTML and JSON-LD are covered because every
 *   string field is checked.
 * - Local files are kept (delete them by hand once the site is checked). Files that cannot be found are listed.
 * Safe to run again: migrated uploads are skipped.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import mongoose from 'mongoose';

import { env } from '@/config/env.js';
import { ensureSrvResolution } from '@/config/srv-dns.js';
import { Upload } from '@/modules/media/media.model.js';
import { escapeRegex } from '@/core/utils/text.js';
import { ghlConfigured, ghlDriver } from '@/services/storage/ghl.js';
import { uploadRoot } from '@/services/storage/storage.js';

const dry = process.argv.includes('--dry');
const fromOrigins = process.argv
  .filter((arg) => arg.startsWith('--from='))
  .map((arg) => arg.slice('--from='.length).replace(/\/+$/, ''));

/** Collections whose documents may hold media URLs. */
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

type Mapping = { pattern: RegExp; url: string };

const rewrite = (value: unknown, mappings: Mapping[], hit: { count: number }): unknown => {
  if (typeof value === 'string') {
    if (!value.includes('/uploads/')) return value;
    let out = value;
    for (const { pattern, url } of mappings) {
      out = out.replace(pattern, () => {
        hit.count += 1;
        return url;
      });
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((item) => rewrite(item, mappings, hit));
  if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof mongoose.Types.ObjectId)) {
    if (value.constructor?.name !== 'Object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v, mappings, hit)]));
  }
  return value;
};

const readStored = async (key: string): Promise<Buffer | null> => {
  const local = await readFile(path.resolve(uploadRoot, ...key.split('/'))).catch(() => null);
  if (local) return local;
  for (const origin of [env.PUBLIC_API_URL, ...fromOrigins].filter(Boolean)) {
    const response = await fetch(`${origin}/uploads/${key}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (response?.ok && !(response.headers.get('content-type') ?? '').includes('application/json')) {
      return Buffer.from(await response.arrayBuffer());
    }
  }
  return null;
};

async function main() {
  if (!ghlConfigured()) throw new Error('Set GHL_PIT_TOKEN and GHL_LOCATION_ID in .env first');
  await ensureSrvResolution(env.DATABASE_URI, env.DNS_FALLBACK_SERVERS);
  await mongoose.connect(env.DATABASE_URI, {
    ...(env.DB_NAME ? { dbName: env.DB_NAME } : {}),
    serverSelectionTimeoutMS: 15_000,
  });
  console.log(`Connected to "${mongoose.connection.name}"${dry ? ' (dry run)' : ''}`);
  const db = mongoose.connection.db!;
  const ghl = ghlDriver();

  // Raw documents: the url getter would otherwise prefix PUBLIC_API_URL.
  const uploads = await Upload.collection
    .find({ $or: [{ storageDriver: 'local' }, { storageDriver: { $exists: false } }] })
    .toArray();
  console.log(`${uploads.length} local upload(s) to migrate`);

  const mappings: Mapping[] = [];
  const missing: string[] = [];
  let migrated = 0;
  for (const upload of uploads) {
    const key = String(upload.storageKey || upload.filename);
    const buffer = await readStored(key);
    if (!buffer) {
      missing.push(key);
      continue;
    }
    let url = `<ghl url for ${key}>`;
    if (!dry) {
      const stored = await ghl.put({ buffer, filename: path.basename(key), mimetype: String(upload.mimetype) });
      url = stored.url;
      await Upload.collection.updateOne(
        { _id: upload._id },
        { $set: { url, storageDriver: 'ghl', storageKey: stored.key } },
      );
    }
    migrated += 1;
    mappings.push({
      pattern: new RegExp(String.raw`(?:https?://[^\s"'<>/]+)?/uploads/${escapeRegex(key)}(?![\w.-])`, 'g'),
      url,
    });
    if (migrated % 20 === 0) console.log(`  ${migrated} uploaded…`);
  }
  console.log(`${dry ? 'Would upload' : 'Uploaded'} ${migrated}; missing ${missing.length}`);

  for (const name of CONTENT_COLLECTIONS) {
    const collection = db.collection(name);
    let docs = 0;
    let refs = 0;
    for await (const doc of collection.find({})) {
      const hit = { count: 0 };
      const { _id, ...rest } = doc;
      const next = rewrite(rest, mappings, hit) as Record<string, unknown>;
      if (!hit.count) continue;
      docs += 1;
      refs += hit.count;
      if (!dry) await collection.updateOne({ _id }, { $set: next });
    }
    if (docs) console.log(`  ${name}: ${refs} reference(s) in ${docs} document(s)${dry ? ' would be' : ''} updated`);
  }

  if (missing.length) {
    console.log(`\nNot found locally or on ${[env.PUBLIC_API_URL, ...fromOrigins].filter(Boolean).join(', ')} (left as local records):`);
    for (const key of missing) console.log(`  - ${key}`);
  }
  await mongoose.disconnect();
}

main().catch(async (error: unknown) => {
  console.error(error);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
