import { Schema } from 'mongoose';

import { logger } from '@/core/logger.js';
import { formAttachmentExtension } from '@/core/middleware/upload.js';
import { storageSettingsService } from '@/modules/storage-settings/storage-settings.service.js';
import { type StorageDriverName, generatedFilename, publicUrl, storage } from '@/services/storage/storage.js';

/**
 * The optional file a visitor attaches to a public form (see `formAttachmentUpload`). Stored as uploaded (no image
 * processing, it may be a PDF or a scan) with a generated, unguessable name, through the driver picked in the admin
 * Storage setting (same as media uploads): GoHighLevel (folder `forms`, absolute URL) or local disk (UPLOAD_DIR/forms,
 * host-relative URL that responses expand with `publicUrl()`). If GoHighLevel fails the file is kept locally, so a
 * visitor's submission is never lost.
 */
export const ATTACHMENT_DIR = 'forms';

export interface Attachment {
  /** Host-relative for local files (`/uploads/forms/<name>`). */
  url: string;
  /** Original filename as sent by the visitor (display only, never used on disk). */
  name: string;
  size: number;
  mimetype: string;
  /** Storage key (`forms/<name>` locally, the GHL file id), used to delete the file. */
  key: string;
  /** Driver that stored the file; records without it are local. */
  driver?: StorageDriverName;
}

/** Optional sub-document on submission models; records without it stay valid. */
export const attachmentField = {
  type: new Schema(
    {
      url: { type: String, required: true },
      name: { type: String, default: '' },
      size: { type: Number, default: 0 },
      mimetype: { type: String, default: '' },
      key: { type: String, default: '' },
      driver: { type: String, enum: ['local', 'ghl'], default: 'local' },
    },
    { _id: false },
  ),
  required: false,
} as const;

export interface IncomingAttachment {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

/** Display name: no path, no control characters, at most 200 characters. */
const displayName = (originalname: string): string =>
  (originalname.split(/[\\/]/).pop() ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim()
    .slice(0, 200) || 'attachment';

/** Writes the file (call only once the rest of the submission has been validated). */
export const storeAttachment = async (file: IncomingAttachment): Promise<Attachment> => {
  const input = {
    buffer: file.buffer,
    filename: generatedFilename(formAttachmentExtension(file.originalname) ?? ''),
    mimetype: file.mimetype,
    dir: ATTACHMENT_DIR,
  };
  let driver = await storageSettingsService.activeDriver(ATTACHMENT_DIR);
  let stored;
  try {
    stored = await driver.put(input);
  } catch (error) {
    if (driver.name === 'local') throw error;
    logger.warn({ err: error }, 'Could not store form attachment in GoHighLevel; storing locally');
    driver = storage;
    stored = await driver.put(input);
  }
  return {
    url: stored.url,
    name: displayName(file.originalname),
    size: file.size,
    mimetype: file.mimetype,
    key: stored.key,
    driver: driver.name,
  };
};

/** Deletes a stored attachment; failures are logged, never thrown (the record is already gone or being rolled back). */
export const removeAttachment = async (attachment: Partial<Attachment> | null | undefined): Promise<void> => {
  const key = attachment?.key;
  if (!key) return;
  try {
    await storageSettingsService.driverFor(attachment.driver).remove(key);
  } catch (error) {
    logger.warn({ err: error, key }, 'Could not delete form attachment');
  }
};

export const attachmentOf = (row: unknown): Partial<Attachment> | undefined => {
  const value = (row as { attachment?: Partial<Attachment> | null } | null | undefined)?.attachment;
  return value && typeof value === 'object' ? value : undefined;
};

/** Copy of a (lean) record with `attachment.url` made absolute for API responses. */
export const withAttachmentUrl = <R extends object>(row: R): R => {
  const attachment = attachmentOf(row);
  if (!attachment?.url) return row;
  return { ...row, attachment: { ...attachment, url: publicUrl(attachment.url) } };
};

/** Absolute link for emails, webhooks and CSV ('' when there is no attachment). */
export const attachmentLink = (attachment: Partial<Attachment> | null | undefined): string =>
  attachment?.url ? publicUrl(attachment.url) : '';

/** Email row value: `name, link`. */
export const attachmentSummary = (attachment: Partial<Attachment> | null | undefined): string =>
  attachment?.url ? `${attachment.name || 'attachment'}, ${attachmentLink(attachment)}` : '(none)';
