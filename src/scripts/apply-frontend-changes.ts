/**
 * Applies a reviewed list of frontend content changes to the database, overwriting the stored values:
 *   npm run content:apply -- <changes.json>            dry run: compare only, writes nothing
 *   npm run content:apply -- <changes.json> --apply    write, after saving the current values to a backup file
 *
 * <changes.json> is an array of { file, path, new } as produced from the frontend's content snapshot diff:
 * - file "src/content/snapshot/pages/<slug>.json"            → Page <slug>, field sections.<path>
 * - file "src/content/snapshot/categories.json#<slug>"       → CourseCategory <slug>, field <path>
 * Only the listed fields change. The backup (backups/content-<timestamp>.json) holds every overwritten value.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import mongoose from 'mongoose';
import { z } from 'zod';

import { loadEnvFile } from '@/config/load-env-file.js';
import { ensureSrvResolution } from '@/config/srv-dns.js';
import { CourseCategory } from '@/modules/course-categories/course-category.model.js';
import { Page } from '@/modules/pages/page.model.js';

loadEnvFile();

type Change = { file: string; path: string; new: unknown };

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const changesFile = args.find((a) => !a.startsWith('--'));

const get = (obj: unknown, dotted: string): unknown =>
  dotted.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);

function target(change: Change): { kind: 'page' | 'category'; slug: string; field: string } {
  const cat = change.file.match(/categories\.json#(.+)$/);
  if (cat) return { kind: 'category', slug: cat[1]!, field: change.path };
  const page = change.file.match(/pages\/([^/]+)\.json$/);
  if (page) return { kind: 'page', slug: page[1]!, field: `sections.${change.path}` };
  throw new Error(`Unrecognised file: ${change.file}`);
}

async function main() {
  if (!changesFile) throw new Error('Usage: npm run content:apply -- <changes.json> [--apply]');
  const changes = JSON.parse(await readFile(changesFile, 'utf8')) as Change[];

  const env = z.object({ DATABASE_URI: z.string().min(1), DB_NAME: z.string().optional() }).parse(process.env);
  await ensureSrvResolution(env.DATABASE_URI, process.env.DNS_FALLBACK_SERVERS);
  await mongoose.connect(env.DATABASE_URI, {
    ...(env.DB_NAME ? { dbName: env.DB_NAME } : {}),
    serverSelectionTimeoutMS: 15_000,
  });
  console.log(`Connected to "${mongoose.connection.name}"${apply ? '' : ' (dry run, nothing is written)'}`);

  const backup: { kind: string; slug: string; field: string; old: unknown }[] = [];
  const writes: { kind: 'page' | 'category'; slug: string; field: string; value: unknown }[] = [];
  let same = 0;
  let missingDocs = 0;

  for (const change of changes) {
    const t = target(change);
    const doc =
      t.kind === 'page'
        ? await Page.findOne({ slug: t.slug }).lean()
        : await CourseCategory.findOne({ slug: t.slug }).lean();
    if (!doc) {
      missingDocs++;
      console.log(`  ! ${t.kind} "${t.slug}" not found, skipped (${t.field})`);
      continue;
    }
    const current = get(doc, t.field);
    if (JSON.stringify(current) === JSON.stringify(change.new)) {
      same++;
      continue;
    }
    const show = (v: unknown) => (JSON.stringify(v) ?? 'undefined').slice(0, 80);
    console.log(`  ~ ${t.kind} "${t.slug}" ${t.field}\n      now: ${show(current)}\n      new: ${show(change.new)}`);
    backup.push({ kind: t.kind, slug: t.slug, field: t.field, old: current });
    writes.push({ ...t, value: change.new });
  }

  console.log(`\n${writes.length} to change, ${same} already up to date, ${missingDocs} skipped (no document).`);

  if (apply && writes.length) {
    const dir = path.resolve(process.cwd(), 'backups');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `content-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await writeFile(file, JSON.stringify(backup, null, 2));
    console.log(`Backup of the current values: ${file}`);
    for (const w of writes) {
      const model = w.kind === 'page' ? Page : CourseCategory;
      await (model as typeof Page).updateOne({ slug: w.slug }, { $set: { [w.field]: w.value } });
    }
    console.log(`Applied ${writes.length} change(s).`);
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
