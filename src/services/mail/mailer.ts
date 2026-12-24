import nodemailer, { type Transporter } from 'nodemailer';

import { env } from '@/config/env.js';
import { logger } from '@/core/logger.js';
import { mailSettingsService } from '@/modules/mail-settings/mail-settings.service.js';

/**
 * Outgoing email. The mail server is picked in the dashboard (Settings > Mail server) and falls back to the MAIL_* /
 * SMTP_* environment variables while the dashboard provider is "none". Gmail / SMTP go through nodemailer, SendGrid
 * over its HTTP API (no SDK needed). When nothing is configured every send is a logged no-op, so form submissions
 * are still stored and a request never fails because of email.
 */
export interface MailMessage {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}

interface MailProvider {
  readonly name: string;
  send(message: MailMessage & { from: string; fromName: string }): Promise<void>;
  /** Checks the connection and login without sending (used by the test button). */
  verify?(): Promise<void>;
}

interface Resolved {
  provider: MailProvider;
  from: string;
  fromName: string;
}

const smtpProvider = (options: {
  host: string;
  port: number;
  secure: boolean;
  /** Accept a self-signed certificate (turns the TLS certificate check off for this server only). */
  allowSelfSigned?: boolean;
  user: string;
  pass: string;
}): MailProvider => {
  const transporter: Transporter = nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: options.secure,
    auth: { user: options.user, pass: options.pass },
    ...(options.allowSelfSigned ? { tls: { rejectUnauthorized: false } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return {
    name: 'smtp',
    async send(message) {
      await transporter.sendMail({
        from: { name: message.fromName, address: message.from },
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html ?? message.text,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      });
    },
    async verify() {
      await transporter.verify();
    },
  };
};

const sendgridProvider = (apiKey: string): MailProvider => ({
  name: 'sendgrid',
  async send(message) {
    const to = (Array.isArray(message.to) ? message.to : [message.to]).map((address) => ({ email: address }));
    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to }],
        from: { email: message.from, name: message.fromName },
        ...(message.replyTo ? { reply_to: { email: message.replyTo } } : {}),
        subject: message.subject,
        content: [
          { type: 'text/plain', value: message.text },
          ...(message.html ? [{ type: 'text/html', value: message.html }] : []),
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(`SendGrid responded ${response.status}: ${await response.text().catch(() => '')}`);
  },
  async verify() {
    const response = await fetch('https://api.sendgrid.com/v3/scopes', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`SendGrid rejected the API key (${response.status})`);
  },
});

interface Source {
  provider: string;
  host?: string;
  port?: number;
  secure?: boolean;
  allowSelfSigned?: boolean;
  user?: string;
  pass?: string;
  sendgridKey?: string;
  fromEmail?: string;
  fromName?: string;
}

const build = (source: Source): MailProvider | null => {
  const { provider, host, port = 587, secure, allowSelfSigned, user, pass, sendgridKey } = source;
  if (provider === 'smtp' && host && user && pass)
    return smtpProvider({ host, port, secure: secure ?? port === 465, allowSelfSigned, user, pass });
  // Google shows app passwords in groups of four.
  if (provider === 'gmail' && user && pass)
    return smtpProvider({ host: 'smtp.gmail.com', port: 465, secure: true, user, pass: pass.replace(/\s+/g, '') });
  if (provider === 'sendgrid' && sendgridKey) return sendgridProvider(sendgridKey);
  return null;
};

let cached: { key: string; resolved: Resolved | null; source: 'dashboard' | 'environment' } | undefined;

/** Dashboard settings first; the environment variables are the fallback. Rebuilt only when the settings change. */
const resolve = async () => {
  const mail = await mailSettingsService.config();
  const fromDashboard = mail.provider !== 'none';
  const source: Source = fromDashboard
    ? mail
    : {
        provider: env.MAIL_PROVIDER,
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE,
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
        sendgridKey: env.SENDGRID_API_KEY,
        fromEmail: env.MAIL_FROM,
        fromName: env.MAIL_FROM_NAME,
      };
  const key = JSON.stringify(source);
  if (cached?.key === key) return cached;
  const provider = build(source);
  const from = source.fromEmail || source.user || '';
  cached = {
    key,
    resolved: provider && from ? { provider, from, fromName: source.fromName || env.MAIL_FROM_NAME } : null,
    source: fromDashboard ? 'dashboard' : 'environment',
  };
  return cached;
};

export const isMailConfigured = async (): Promise<boolean> => Boolean((await resolve()).resolved);

/** Sends an email; resolves `false` (and logs) instead of throwing when mail is off or delivery fails. */
export const sendMail = async (message: MailMessage): Promise<boolean> => {
  const { resolved } = await resolve();
  if (!resolved) {
    logger.debug({ subject: message.subject }, 'Mail not configured; skipping email');
    return false;
  }
  try {
    await resolved.provider.send({ ...message, from: resolved.from, fromName: resolved.fromName });
    return true;
  } catch (error) {
    logger.error({ err: error, provider: resolved.provider.name, subject: message.subject }, 'Email delivery failed');
    return false;
  }
};

/** Used by the "Send test email" button: throws the real error so the dashboard can show it. */
export const sendMailStrict = async (message: MailMessage): Promise<{ provider: string; from: string }> => {
  const { resolved } = await resolve();
  if (!resolved) throw new Error('No mail server is set up yet. Save the mail server settings first.');
  await resolved.provider.verify?.();
  await resolved.provider.send({ ...message, from: resolved.from, fromName: resolved.fromName });
  return { provider: resolved.provider.name, from: resolved.from };
};

/** Short description of the active mail server for the dashboard status line. */
export const mailStatus = async () => {
  const { resolved, source } = await resolve();
  return resolved
    ? { configured: true, provider: resolved.provider.name, from: resolved.from, source }
    : { configured: false, source };
};
