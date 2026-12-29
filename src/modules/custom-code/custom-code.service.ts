import { randomUUID } from 'node:crypto';

import { revalidateFrontend } from '@/services/revalidate.js';

import { CustomCodeSetting } from './custom-code.model.js';
import type { CodePlacement, CustomCodeInput } from './custom-code.schema.js';

const KEY = 'customCode';

export interface CodeSnippet {
  id: string;
  name: string;
  placement: CodePlacement;
  code: string;
  enabled: boolean;
}

/** Must match the frontend's cacheTag in getCustomCode (src/lib/api/data.ts). */
const revalidate = () => {
  revalidateFrontend({ paths: ['/'], tags: ['custom-code'] });
};

/** The stored document, as lean() returns it. */
interface StoredDoc {
  snippets?: { id: string; name: string; placement: CodePlacement; code: string; enabled?: boolean | null }[];
  updatedAt?: Date | null;
}

const findDoc = () => CustomCodeSetting.findOne({ key: KEY }).lean<StoredDoc | null>();

const toSnippets = (doc: StoredDoc | null): CodeSnippet[] =>
  (doc?.snippets ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    placement: s.placement,
    code: s.code,
    enabled: s.enabled ?? true,
  }));

/** Everything, for the dashboard (admin and above). */
const view = async () => {
  const doc = await findDoc();
  return { snippets: toSnippets(doc), updatedAt: doc?.updatedAt ?? null };
};

/** What the website renders: enabled snippets only, and only where they go and their code. */
const publicList = async () =>
  toSnippets(await findDoc())
    .filter((s) => s.enabled)
    .map(({ placement, code }) => ({ placement, code }));

/** Replaces the whole list (the dashboard always sends every snippet). */
const update = async (input: CustomCodeInput, userId: string) => {
  const seen = new Set<string>();
  const snippets = input.snippets.map((s) => {
    // A missing or repeated id gets a fresh one, so the dashboard can always tell rows apart.
    const id = s.id && !seen.has(s.id) ? s.id : randomUUID();
    seen.add(id);
    return { id, name: s.name, placement: s.placement, code: s.code, enabled: s.enabled };
  });
  await CustomCodeSetting.updateOne(
    { key: KEY },
    { $set: { snippets, updatedBy: userId }, $setOnInsert: { key: KEY } },
    { upsert: true, runValidators: true },
  );
  revalidate();
  return view();
};

export const customCodeService = { view, publicList, update };
