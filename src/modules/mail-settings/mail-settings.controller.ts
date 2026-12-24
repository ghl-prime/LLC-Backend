import { endpoint } from '@/core/http/endpoint.js';
import { currentUserId } from '@/core/middleware/auth.js';
import { mailStatus, sendMailStrict } from '@/services/mail/mailer.js';
import { renderEmail } from '@/services/mail/templates.js';

import { mailSettingsSchemas } from './mail-settings.schema.js';
import { mailSettingsService } from './mail-settings.service.js';

/** Readable cause for the dashboard, without stack traces. */
const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Unknown error');

export const mailSettingsController = {
  get: endpoint({}, async () => ({
    data: { ...(await mailSettingsService.view()), status: await mailStatus() },
  })),
  update: endpoint(mailSettingsSchemas.update, async ({ body, req }) => {
    const data = await mailSettingsService.update(body, currentUserId(req));
    return { message: 'Mail server saved', data: { ...data, status: await mailStatus() } };
  }),
  /** Sends a real email with the saved settings and reports the server's own error when it fails. */
  test: endpoint(mailSettingsSchemas.test, async ({ body }) => {
    const { html, text } = renderEmail({
      heading: 'Your mail server works',
      paragraphs: [
        'This is a test email from the London Language Club dashboard. If you can read it, emails are being delivered.',
      ],
    });
    try {
      const sent = await sendMailStrict({ to: body.to, subject: 'Test email from London Language Club', text, html });
      return { message: `Test email sent to ${body.to}`, data: { ok: true, ...sent } };
    } catch (error) {
      return { message: 'The test email could not be sent', data: { ok: false, error: errorText(error) } };
    }
  }),
};
