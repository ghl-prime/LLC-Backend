/**
 * Uploads course cover images to GoHighLevel media storage and sets them on courses that have no image yet.
 *
 *   npx tsx src/scripts/course-images-to-ghl.ts <plan.json>            dry run: lists what would change
 *   npx tsx src/scripts/course-images-to-ghl.ts <plan.json> --apply    upload + write
 *
 * plan.json:
 *   {
 *     "images":  { "<name>": { "file": "C:/abs/path/<name>.webp", "alt": "..." }, ... },
 *     "courses": { "<course slug>": "<image name>", ... }
 *   }
 *
 * - Each image is uploaded once to the GHL folder `website-images/course-images` and recorded in the media library
 *   (Upload + Folder), so it can be reused from the admin. Uploaded URLs are cached in `<plan>.uploaded.json`, so a
 *   re-run never uploads the same image twice.
 * - Only courses without `image.src` are changed (pass --force to replace existing images too).
 * - Before writing, the current `image` of every course to change is saved to backups/course-images-<time>.json.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import mongoose from 'mongoose';
import sharp from 'sharp';

import { env } from '@/config/env.js';
import { loadEnvFile } from '@/config/load-env-file.js';
import { ensureSrvResolution } from '@/config/srv-dns.js';
import { Course } from '@/modules/courses/course.model.js';
import { Folder, Upload } from '@/modules/media/media.model.js';
import { ghlConfigured, ghlDriver } from '@/services/storage/ghl.js';

loadEnvFile();

const DIR = 'website-images/course-images';
const ROOT = 'website-images';

interface Plan {
  images: Record<string, { file: string; alt: string }>;
  courses: Record<string, string>;
}

const args = process.argv.slice(2);
const planPath = args.find((a) => !a.startsWith('--'));
const apply = args.includes('--apply');
const force = args.includes('--force');

const main = async () => {
  if (!planPath) throw new Error('Usage: course-images-to-ghl.ts <plan.json> [--apply] [--force]');
  const plan = JSON.parse(await readFile(planPath, 'utf8')) as Plan;

  for (const [slug, name] of Object.entries(plan.courses)) {
    const image = plan.images[name];
    if (!image) throw new Error(`Course "${slug}" uses unknown image "${name}"`);
    if (!existsSync(image.file)) throw new Error(`Missing file for "${name}": ${image.file}`);
  }

  await ensureSrvResolution(env.DATABASE_URI, process.env.DNS_FALLBACK_SERVERS);
  await mongoose.connect(env.DATABASE_URI, env.DB_NAME ? { dbName: env.DB_NAME } : {});
  console.log(`Connected to "${mongoose.connection.name}"${apply ? '' : ' (dry run, nothing is written)'}\n`);

  const courses = await Course.find({ slug: { $in: Object.keys(plan.courses) } }, { slug: 1, title: 1, image: 1 }).lean();
  const bySlug = new Map(courses.map((c) => [c.slug, c]));
  const todo: { slug: string; title: string; name: string; old: unknown }[] = [];
  let skipped = 0;
  for (const [slug, name] of Object.entries(plan.courses)) {
    const course = bySlug.get(slug);
    if (!course) {
      console.log(`  ! no course "${slug}"`);
      skipped += 1;
      continue;
    }
    if (course.image?.src && !force) {
      skipped += 1;
      continue;
    }
    todo.push({ slug, title: course.title, name, old: course.image ?? null });
  }
  for (const t of todo) console.log(`  ~ ${t.title}  ->  ${t.name}`);
  const used = [...new Set(todo.map((t) => t.name))];
  console.log(`\n${todo.length} course(s) to change using ${used.length} image(s), ${skipped} skipped.`);

  if (!apply || todo.length === 0) return;
  if (!ghlConfigured()) throw new Error('GHL_PIT_TOKEN and GHL_LOCATION_ID must be set in .env');

  // 1. Upload (cached so a re-run does not upload twice).
  const cachePath = `${planPath}.uploaded.json`;
  const uploaded: Record<string, string> = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, 'utf8')) : {};
  await Folder.updateOne({ path: ROOT }, { $setOnInsert: { path: ROOT, name: ROOT, parent: '' } }, { upsert: true });
  await Folder.updateOne({ path: DIR }, { $setOnInsert: { path: DIR, name: 'course-images', parent: ROOT } }, { upsert: true });
  const driver = ghlDriver();
  for (const name of used) {
    if (uploaded[name]) continue;
    const { file, alt } = plan.images[name]!;
    const buffer = await readFile(file);
    const meta = await sharp(buffer).metadata();
    const filename = `course-${name}.webp`;
    const { key, url } = await driver.put({ buffer, filename, mimetype: 'image/webp', dir: DIR });
    await Upload.create({
      filename,
      originalName: path.basename(file),
      url,
      mimetype: 'image/webp',
      size: buffer.length,
      width: meta.width,
      height: meta.height,
      alt,
      folder: DIR,
      storageDriver: 'ghl',
      storageKey: key,
    });
    uploaded[name] = url;
    await writeFile(cachePath, JSON.stringify(uploaded, null, 2));
    console.log(`  ↑ ${name}  ${url}`);
  }

  // 2. Back up, then write.
  await mkdir('backups', { recursive: true });
  const backup = path.join('backups', `course-images-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  await writeFile(backup, JSON.stringify(todo.map(({ slug, old }) => ({ slug, image: old })), null, 2));
  console.log(`\nBackup of the current values: ${path.resolve(backup)}`);

  for (const t of todo) {
    await Course.updateOne({ slug: t.slug }, { $set: { image: { src: uploaded[t.name], alt: plan.images[t.name]!.alt } } });
  }
  console.log(`Applied ${todo.length} change(s).`);
};

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
