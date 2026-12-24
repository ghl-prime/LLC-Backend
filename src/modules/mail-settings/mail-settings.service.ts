import { env, isProduction } from '@/config/env.js';
import { AppError } from '@/core/http/app-error.js';
import { logger } from '@/core/logger.js';
import {
  type SecretBox,
  SecretDecryptError,
  createSecretBox,
  resolveEncryptionKey,
} from '@/modules/visibility/connections/crypto.js';

import { MailSetting } from './mail-settings.model.js';
import type { MailSettingsInput } from './mail-settings.schema.js';

const KEY = 'mail';
const CACHE_MS = 30_000;
const AAD = { pass: 'mail-settings:pass', sendgridKey: 'mail-settings:sendgridKey' } as const;

export type MailProviderName = 'none' | 'smtp' | 'gmail' | 'sendgrid';

/** Saved settings with the secrets decrypted (server use only). */
export interface MailConfig {
  provider: MailProviderName;
  host: string;
  port: number;
  secure: boolean;
  allowSelfSigned: boolean;
  user: string;
  pass: string;
  sendgridKey: string;
  fromEmail: string;
  fromName: string;
}

let box: SecretBox | undefined;
const getBox = (): SecretBox =>
  (box ??= createSecretBox(
    resolveEncryptionKey({
      settingsKey: env.SETTINGS_ENCRYPTION_KEY,
      jwtSecret: env.JWT_ACCESS_SECRET,
      production: isProduction,
      warn: (message) => logger.warn(message),
    }),
  ));

const decrypt = (payload: string | null | undefined, aad: string): string => {
  if (!payload) return '';
  try {
    return getBox().decrypt(payload, aad);
  } catch (error) {
    // A wrong or rotated key must not take the site down: mail just falls back to the environment settings.
    logger.error({ err: error instanceof SecretDecryptError ? error.message : error }, 'Saved mail credential could not be decrypted');
    return '';
  }
};

const toConfig = (doc: Awaited<ReturnType<typeof findDoc>>): MailConfig => ({
  provider: (doc?.provider as MailProviderName | undefined) ?? 'none',
  host: doc?.host ?? '',
  port: doc?.port ?? 587,
  secure: doc?.secure ?? false,
  allowSelfSigned: doc?.allowSelfSigned ?? false,
  user: doc?.user ?? '',
  pass: decrypt(doc?.passEnc, AAD.pass),
  sendgridKey: decrypt(doc?.sendgridKeyEnc, AAD.sendgridKey),
  fromEmail: doc?.fromEmail ?? '',
  fromName: doc?.fromName ?? '',
});

const findDoc = () => MailSetting.findOne({ key: KEY }).lean();

let cached: { config: MailConfig; at: number } | null = null;

/** Saved settings with decrypted secrets, cached for 30 s (the mailer reads this on every send). */
const config = async (): Promise<MailConfig> => {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.config;
  const value = toConfig(await findDoc());
  cached = { config: value, at: Date.now() };
  return value;
};

/** What the dashboard sees: secrets are never returned, only whether they are set. */
const view = async () => {
  const doc = await findDoc();
  const c = toConfig(doc);
  return {
    provider: c.provider,
    host: c.host,
    port: c.port,
    secure: c.secure,
    allowSelfSigned: c.allowSelfSigned,
    user: c.user,
    hasPass: Boolean(c.pass),
    hasSendgridKey: Boolean(c.sendgridKey),
    fromEmail: c.fromEmail,
    fromName: c.fromName,
    /** Set on the server instead (MAIL_PROVIDER); used while the dashboard provider is "none". */
    envProvider: env.MAIL_PROVIDER,
    updatedAt: doc?.updatedAt ?? null,
  };
};

const update = async (input: MailSettingsInput, userId: string) => {
  const current = await config();
  const pass = input.pass ? input.pass : current.pass;
  const sendgridKey = input.sendgridKey ? input.sendgridKey.trim() : current.sendgridKey;

  const missing: string[] = [];
  if (input.provider === 'smtp') {
    if (!input.host) missing.push('host');
    if (!input.user) missing.push('user');
    if (!pass) missing.push('pass');
  }
  if (input.provider === 'gmail') {
    if (!input.user) missing.push('user');
    if (!pass) missing.push('pass');
  }
  if (input.provider === 'sendgrid') {
    if (!sendgridKey) missing.push('sendgridKey');
    if (!input.fromEmail) missing.push('fromEmail');
  }
  if (missing.length) {
    throw AppError.badRequest(
      'Fill in the required mail server fields',
      // Same shape as validation errors, so the dashboard marks the fields.
      missing.map((path) => ({ path, message: 'Required for this mail provider' })),
    );
  }

  const set = {
    provider: input.provider,
    host: input.host,
    port: input.port,
    secure: input.secure,
    allowSelfSigned: input.allowSelfSigned,
    user: input.user,
    fromEmail: input.fromEmail,
    fromName: input.fromName,
    updatedBy: userId,
    ...(input.pass ? { passEnc: getBox().encrypt(input.pass, AAD.pass) } : {}),
    ...(input.sendgridKey ? { sendgridKeyEnc: getBox().encrypt(input.sendgridKey.trim(), AAD.sendgridKey) } : {}),
  };
  await MailSetting.updateOne({ key: KEY }, { $set: set, $setOnInsert: { key: KEY } }, { upsert: true, runValidators: true });
  cached = null;
  return view();
};

/** Drops the cached settings, so the next send reads the database again. */
const invalidate = () => {
  cached = null;
};

export const mailSettingsService = { config, view, update, invalidate };
