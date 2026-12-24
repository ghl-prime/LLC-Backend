import { type InferSchemaType, Schema, model } from 'mongoose';

/**
 * Outgoing mail server chosen in the dashboard (Settings > Mail server). One document, key `mail`. The password and
 * SendGrid key are stored encrypted (AES-256-GCM, SETTINGS_ENCRYPTION_KEY) and never returned to the dashboard.
 * While the provider is `none` (or nothing is saved) the MAIL_* / SMTP_* environment variables are used instead.
 */
const mailSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'mail' },
    provider: { type: String, enum: ['none', 'smtp', 'gmail', 'sendgrid'], required: true, default: 'none' },
    host: { type: String, default: '' },
    port: { type: Number, default: 587 },
    /** true = SSL/TLS from the first byte (usually 465); false = STARTTLS upgrade (usually 587). */
    secure: { type: Boolean, default: false },
    /** Accept a self-signed TLS certificate (turns the certificate check off for this server only). */
    allowSelfSigned: { type: Boolean, default: false },
    user: { type: String, default: '' },
    passEnc: { type: String, default: '' },
    sendgridKeyEnc: { type: String, default: '' },
    fromEmail: { type: String, default: '' },
    fromName: { type: String, default: '' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, versionKey: false },
);

export type MailSettingRecord = InferSchemaType<typeof mailSettingSchema>;
/**
 * Stored as the `key: 'mail'` document of the existing `sitesettings` collection (next to `key: 'site'`), not a
 * collection of its own: the shared Atlas cluster is at its 500-collection limit, so a new collection cannot be
 * created. Every query on that collection filters by `key`, so the two documents never mix.
 */
export const MailSetting = model('MailSetting', mailSettingSchema, 'sitesettings');
