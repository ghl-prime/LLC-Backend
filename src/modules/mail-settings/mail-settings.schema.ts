import { z } from 'zod';

export const mailProviderName = z.enum(['none', 'smtp', 'gmail', 'sendgrid']);

const text = (max: number) => z.string().trim().max(max);

export const mailSettingsSchemas = {
  update: {
    body: z.object({
      provider: mailProviderName,
      host: text(253).default(''),
      port: z.coerce.number().int().min(1).max(65535).default(587),
      secure: z.boolean().default(false),
      allowSelfSigned: z.boolean().default(false),
      user: text(254).default(''),
      /** Empty or missing keeps the saved password. */
      pass: z.string().max(1024).optional(),
      /** Empty or missing keeps the saved key. */
      sendgridKey: z.string().max(1024).optional(),
      fromEmail: z.union([z.email('Please enter a valid email address.').trim().toLowerCase().max(254), z.literal('')]).default(''),
      fromName: text(120).default(''),
    }),
  },
  test: { body: z.object({ to: z.email('Please enter a valid email address.').trim().toLowerCase().max(254) }) },
};

export type MailSettingsInput = z.output<typeof mailSettingsSchemas.update.body>;
