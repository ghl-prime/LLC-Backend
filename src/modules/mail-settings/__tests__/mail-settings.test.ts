import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { createTransport, sendMail, verify } = vi.hoisted(() => {
  const sendMail = vi.fn(() => Promise.resolve({}));
  const verify = vi.fn(() => Promise.resolve(true));
  return { sendMail, verify, createTransport: vi.fn(() => ({ sendMail, verify })) };
});
vi.mock('nodemailer', () => ({ default: { createTransport } }));

import { isMailConfigured, mailStatus, sendMail as send, sendMailStrict } from '@/services/mail/mailer.js';

import { MailSetting } from '../mail-settings.model.js';
import { mailSettingsService } from '../mail-settings.service.js';

/** The saved document returned by MailSetting.findOne().lean(). */
let saved: Record<string, unknown> | null = null;

beforeEach(() => {
  saved = null;
  mailSettingsService.invalidate();
  vi.spyOn(MailSetting, 'findOne').mockImplementation(() => ({ lean: () => Promise.resolve(saved) }) as never);
  vi.spyOn(MailSetting, 'updateOne').mockImplementation(((_filter: unknown, update: { $set: Record<string, unknown> }) => {
    saved = { ...(saved ?? {}), ...update.$set };
    return Promise.resolve({ acknowledged: true });
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  createTransport.mockClear();
  sendMail.mockClear();
  verify.mockClear();
});

const smtp = {
  provider: 'smtp' as const,
  host: 'mail.example.com',
  port: 587,
  secure: true,
  allowSelfSigned: true,
  user: 'leads@example.com',
  pass: 'secret-password',
  fromEmail: 'no-reply@example.com',
  fromName: 'Example',
};
const userId = '64b7f0c2a1b2c3d4e5f60718';

describe('mailSettingsService', () => {
  it('stores the password encrypted and never returns it', async () => {
    const view = await mailSettingsService.update(smtp, userId);
    expect(saved?.passEnc).toEqual(expect.any(String));
    expect(saved?.passEnc).not.toContain('secret-password');
    expect(view).toMatchObject({ provider: 'smtp', host: 'mail.example.com', allowSelfSigned: true, hasPass: true });
    expect(JSON.stringify(view)).not.toContain('secret-password');
    expect((await mailSettingsService.config()).pass).toBe('secret-password');
  });

  it('keeps the saved password when the field is left empty', async () => {
    await mailSettingsService.update(smtp, userId);
    const before = saved?.passEnc;
    await mailSettingsService.update({ ...smtp, pass: '', host: 'mail2.example.com' }, userId);
    expect(saved?.passEnc).toBe(before);
    expect(await mailSettingsService.config()).toMatchObject({ host: 'mail2.example.com', pass: 'secret-password' });
  });

  it('rejects SMTP without host, username or password, naming the fields', async () => {
    const error: unknown = await mailSettingsService.update({ ...smtp, host: '', user: '', pass: '' }, userId).catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 400 });
    const details = (error as { details: { path: string }[] }).details;
    expect(details.map((d) => d.path)).toEqual(['host', 'user', 'pass']);
  });
});

describe('mailer with dashboard settings', () => {
  it('sends through the saved SMTP server, accepting a self-signed certificate when chosen', async () => {
    await mailSettingsService.update(smtp, userId);
    expect(await send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' })).toBe(true);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'mail.example.com', port: 587, secure: true, tls: { rejectUnauthorized: false } }),
    );
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: { name: 'Example', address: 'no-reply@example.com' } }));
    expect(await mailStatus()).toMatchObject({ configured: true, provider: 'smtp', source: 'dashboard' });
  });

  it('checks the certificate when "automatic" is chosen', async () => {
    await mailSettingsService.update({ ...smtp, allowSelfSigned: false }, userId);
    await send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' });
    const options = (createTransport.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];
    expect(options).toMatchObject({ host: 'mail.example.com' });
    expect(options).not.toHaveProperty('tls');
  });

  it('falls back to the environment, which is off in tests, while the provider is "none"', async () => {
    expect(await isMailConfigured()).toBe(false);
    expect(await mailStatus()).toEqual({ configured: false, source: 'environment' });
    expect(await send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' })).toBe(false);
    await expect(sendMailStrict({ to: 'a@example.com', subject: 'Hi', text: 'Hello' })).rejects.toThrow(/No mail server/);
  });

  it('reports the real error for the test email', async () => {
    await mailSettingsService.update(smtp, userId);
    verify.mockRejectedValueOnce(new Error('Invalid login: 535 Authentication failed'));
    await expect(sendMailStrict({ to: 'a@example.com', subject: 'Hi', text: 'Hello' })).rejects.toThrow('535');
  });
});
