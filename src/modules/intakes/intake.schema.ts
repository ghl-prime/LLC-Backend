import { z } from 'zod';

import { idParams, imageSrc } from '@/core/validation/common.js';

/** YouTube id, or a youtube.com / youtu.be / Shorts / embed link that contains one. */
export const youtubeIdFrom = (value: string): string | undefined => {
  const v = value.trim();
  if (/^[\w-]{11}$/.test(v)) return v;
  const match = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(v);
  return match?.[1];
};

const youtube = z
  .string()
  .trim()
  .max(300)
  .transform((value, ctx) => {
    if (!value) return '';
    const id = youtubeIdFrom(value);
    if (!id) {
      ctx.addIssue({ code: 'custom', message: 'Paste a YouTube link or video id' });
      return z.NEVER;
    }
    return id;
  });

const videoUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((value) => !value || value.startsWith('/') || /^https?:\/\//i.test(value), 'Must be a /path or an http(s) URL');

const fields = z.object({
  title: z.string().trim().min(1, 'Enter a title').max(160),
  poster: imageSrc,
  posterAlt: z.string().trim().max(300).optional(),
  youtubeId: youtube.optional(),
  videoUrl: videoUrl.optional(),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  isPublished: z.boolean().optional(),
});
export type IntakeInput = z.infer<typeof fields>;

const hasVideo = (v: { youtubeId?: string; videoUrl?: string }) => Boolean(v.youtubeId || v.videoUrl);

export const intakeSchemas = {
  byId: { params: idParams },
  create: {
    body: fields
      .strict()
      .refine(hasVideo, { error: 'Add a YouTube link or a video URL', path: ['youtubeId'] })
      .refine((v) => v.endsAt > v.startsAt, { error: 'Must be after the start', path: ['endsAt'] }),
  },
  update: {
    params: idParams,
    body: fields
      .partial()
      .strict()
      .refine((v) => Object.keys(v).length > 0, 'Nothing to update'),
  },
};
