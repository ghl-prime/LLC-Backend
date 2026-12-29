import { z } from 'zod';

/** Where a snippet goes on the page: inside <head>, first in <body>, or last in <body>. */
export const CODE_PLACEMENTS = ['head', 'bodyStart', 'bodyEnd'] as const;
export type CodePlacement = (typeof CODE_PLACEMENTS)[number];

export const MAX_SNIPPETS = 30;
export const MAX_CODE_LENGTH = 20_000;
export const MAX_NAME_LENGTH = 120;

const snippet = z.object({
  /** Kept from the dashboard when editing; a new snippet gets one on save. */
  id: z
    .string()
    .trim()
    .regex(/^[\w-]{1,64}$/)
    .optional(),
  name: z.string().trim().min(1, 'Give the snippet a name').max(MAX_NAME_LENGTH),
  placement: z.enum(CODE_PLACEMENTS),
  /** Stored exactly as pasted (only surrounding whitespace is dropped): it is the provider's own code. */
  code: z.string().trim().min(1, 'Paste the code').max(MAX_CODE_LENGTH),
  enabled: z.boolean().default(true),
});

export const customCodeSchemas = {
  update: {
    body: z
      .object({ snippets: z.array(snippet).max(MAX_SNIPPETS, `At most ${MAX_SNIPPETS} snippets`) })
      .strict(),
  },
};

export type CustomCodeInput = z.output<typeof customCodeSchemas.update.body>;
