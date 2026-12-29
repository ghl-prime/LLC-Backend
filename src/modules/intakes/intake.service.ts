import { AppError } from '@/core/http/app-error.js';
import { revalidateFrontend } from '@/services/revalidate.js';
import { publicUrl, storedUrl } from '@/services/storage/storage.js';

import { Intake } from './intake.model.js';
import { overlaps, statusAt } from './intake.schedule.js';
import type { IntakeInput } from './intake.schema.js';

const revalidate = () => {
  revalidateFrontend({ paths: ['/'], tags: ['intakes'] });
};

type Lean = { _id: unknown; startsAt: Date; endsAt: Date; poster: string; videoUrl?: string | null };

/** Stored paths are host-relative (`/uploads/...`); responses expand them with PUBLIC_API_URL. */
const withUrls = <T extends Lean>(item: T) => ({
  ...item,
  poster: publicUrl(item.poster),
  videoUrl: item.videoUrl ? publicUrl(item.videoUrl) : '',
});

const stored = <T extends Partial<IntakeInput>>(input: T): T => ({
  ...input,
  ...(input.poster ? { poster: storedUrl(input.poster) } : {}),
  ...(input.videoUrl ? { videoUrl: storedUrl(input.videoUrl) } : {}),
});

const fmt = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');

/** Published windows must not overlap, so only one intake is ever live. */
const assertNoOverlap = async (window: { startsAt: Date; endsAt: Date }, exceptId?: string) => {
  const clash = await Intake.findOne({
    isPublished: true,
    startsAt: { $lt: window.endsAt },
    endsAt: { $gt: window.startsAt },
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  }).lean();
  if (clash && overlaps(window, clash)) {
    throw AppError.conflict(
      `These dates overlap "${clash.title}" (${fmt(clash.startsAt)} to ${fmt(clash.endsAt)} UTC). Change the dates or hide that intake first.`,
      [{ path: 'startsAt', message: `Overlaps "${clash.title}"` }],
    );
  }
};

/** Website: published intakes that have not ended yet, soonest first; the page picks the live one by the clock. */
const listPublic = async (now = new Date()) =>
  (
    await Intake.find({ isPublished: true, endsAt: { $gt: now } })
      .select('title poster posterAlt youtubeId videoUrl startsAt endsAt')
      .sort({ startsAt: 1 })
      .limit(50)
      .lean()
  ).map(withUrls);

/** Dashboard: every intake, newest schedule first, with its status right now. */
const listAdmin = async (now = new Date()) =>
  (await Intake.find().sort({ startsAt: -1 }).lean()).map((item) => ({
    ...withUrls(item),
    status: statusAt(item, now),
  }));

const create = async (input: IntakeInput) => {
  if (input.isPublished !== false) await assertNoOverlap(input);
  const item = await Intake.create(stored(input));
  revalidate();
  return withUrls(item.toObject());
};

const update = async (id: string, input: Partial<IntakeInput>) => {
  const current = await Intake.findById(id).lean();
  if (!current) throw AppError.notFound('Intake');
  const next = { ...current, ...input };
  if (!next.youtubeId && !next.videoUrl) {
    throw AppError.badRequest('Add a YouTube link or a video URL', [{ path: 'youtubeId', message: 'Required' }]);
  }
  if (next.endsAt <= next.startsAt) {
    throw AppError.badRequest('The end must be after the start', [{ path: 'endsAt', message: 'Must be after the start' }]);
  }
  if (next.isPublished) await assertNoOverlap(next, id);
  const item = await Intake.findByIdAndUpdate(id, { $set: stored(input) }, { new: true, runValidators: true }).lean();
  if (!item) throw AppError.notFound('Intake');
  revalidate();
  return withUrls(item);
};

const remove = async (id: string) => {
  const item = await Intake.findByIdAndDelete(id);
  if (!item) throw AppError.notFound('Intake');
  revalidate();
};

export const intakeService = { listPublic, listAdmin, create, update, remove };
