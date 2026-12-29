import { type InferSchemaType, Schema, model } from 'mongoose';

/**
 * A scheduled intake promotion (Home "Our key services" video): title, poster and video, shown on the website only
 * between `startsAt` and `endsAt`. Published windows never overlap, so at any moment at most one intake is live.
 */
const intakeSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    poster: { type: String, required: true, trim: true },
    posterAlt: { type: String, trim: true, default: '' },
    /** YouTube video id (from a youtube.com / youtu.be / Shorts link). */
    youtubeId: { type: String, trim: true, default: '' },
    /** A self-hosted video file (e.g. an .mp4 link); played instead of YouTube when set. */
    videoUrl: { type: String, trim: true, default: '' },
    startsAt: { type: Date, required: true, index: true },
    endsAt: { type: Date, required: true, index: true },
    isPublished: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

export type IntakeRecord = InferSchemaType<typeof intakeSchema>;
export const Intake = model('Intake', intakeSchema);
