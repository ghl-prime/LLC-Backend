import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { revalidateFrontend } = vi.hoisted(() => ({ revalidateFrontend: vi.fn() }));
vi.mock('@/services/revalidate.js', () => ({ revalidateFrontend }));

import { CustomCodeSetting } from '../custom-code.model.js';
import { MAX_CODE_LENGTH, MAX_SNIPPETS, customCodeSchemas } from '../custom-code.schema.js';
import { customCodeService } from '../custom-code.service.js';

/** The saved document returned by CustomCodeSetting.findOne().lean(). */
let saved: Record<string, unknown> | null = null;
let filter: unknown;

beforeEach(() => {
  saved = null;
  vi.spyOn(CustomCodeSetting, 'findOne').mockImplementation(((f: unknown) => {
    filter = f;
    return { lean: () => Promise.resolve(saved) };
  }) as never);
  vi.spyOn(CustomCodeSetting, 'updateOne').mockImplementation(((
    _filter: unknown,
    update: { $set: Record<string, unknown> },
  ) => {
    saved = { ...(saved ?? {}), ...update.$set };
    return Promise.resolve({ acknowledged: true });
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  revalidateFrontend.mockClear();
});

const userId = '64b7f0c2a1b2c3d4e5f60718';
const parse = (body: unknown) => customCodeSchemas.update.body.safeParse(body);
const verification = {
  name: 'Search Console',
  placement: 'head' as const,
  code: '<meta name="google-site-verification" content="abc" />',
  enabled: true,
};

describe('custom code validation', () => {
  it('accepts a valid list and defaults enabled to true', () => {
    const result = parse({ snippets: [{ name: 'GTM', placement: 'bodyStart', code: '<noscript></noscript>' }] });
    expect(result.success).toBe(true);
    expect(result.data?.snippets[0]?.enabled).toBe(true);
  });

  it('rejects an unknown placement, an empty name or code, and unknown fields', () => {
    expect(parse({ snippets: [{ ...verification, placement: 'footer' }] }).success).toBe(false);
    expect(parse({ snippets: [{ ...verification, name: '  ' }] }).success).toBe(false);
    expect(parse({ snippets: [{ ...verification, code: '' }] }).success).toBe(false);
    expect(parse({ snippets: [], other: true }).success).toBe(false);
  });

  it('enforces the size limits', () => {
    expect(parse({ snippets: Array.from({ length: MAX_SNIPPETS }, () => verification) }).success).toBe(true);
    expect(parse({ snippets: Array.from({ length: MAX_SNIPPETS + 1 }, () => verification) }).success).toBe(false);
    expect(parse({ snippets: [{ ...verification, code: 'x'.repeat(MAX_CODE_LENGTH + 1) }] }).success).toBe(false);
    expect(parse({ snippets: [{ ...verification, name: 'x'.repeat(121) }] }).success).toBe(false);
  });
});

describe('customCodeService', () => {
  it('reads and writes only the customCode document of sitesettings', async () => {
    expect(CustomCodeSetting.collection.collectionName).toBe('sitesettings');
    await customCodeService.view();
    expect(filter).toEqual({ key: 'customCode' });
  });

  it('gives new snippets an id, keeps existing ids, and revalidates the website', async () => {
    const view = await customCodeService.update(
      { snippets: [{ ...verification, id: 'keep-me' }, { ...verification, name: 'Second' }] },
      userId,
    );
    expect(view.snippets[0]?.id).toBe('keep-me');
    expect(view.snippets[1]?.id).toEqual(expect.any(String));
    expect(view.snippets[1]?.id).not.toBe('keep-me');
    expect(revalidateFrontend).toHaveBeenCalledWith({ paths: ['/'], tags: ['custom-code'] });
  });

  it('exposes only enabled snippets, with placement and code only, to the website', async () => {
    await customCodeService.update(
      {
        snippets: [
          verification,
          { name: 'Old pixel', placement: 'bodyEnd', code: '<script>old()</script>', enabled: false },
        ],
      },
      userId,
    );
    expect(await customCodeService.publicList()).toEqual([{ placement: 'head', code: verification.code }]);
  });

  it('returns an empty list before anything is saved', async () => {
    expect(await customCodeService.publicList()).toEqual([]);
    expect(await customCodeService.view()).toEqual({ snippets: [], updatedAt: null });
  });
});
