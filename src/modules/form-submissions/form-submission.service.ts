import { env } from '@/config/env.js';
import {
  type IncomingAttachment,
  attachmentSummary,
  removeAttachment,
  storeAttachment,
} from '@/core/attachments.js';
import { AppError } from '@/core/http/app-error.js';
import { withNationalityCountry } from '@/core/nationalities.js';
import { type InboxRow, attachmentColumn, createInboxService, triageColumns } from '@/core/inbox-service.js';
import type { RequestMeta } from '@/core/submissions.js';
import { formWebhookService } from '@/modules/form-webhooks/form-webhook.service.js';
import { genericSource } from '@/modules/form-webhooks/form-webhook.sources.js';
import { markLead } from '@/modules/visitors/visitors.service.js';
import { sendMail } from '@/services/mail/mailer.js';
import { renderEmail } from '@/services/mail/templates.js';

import { FormSetting, FormSubmission } from './form-submission.model.js';
import type { FormSettingInput, FormSubmissionInput } from './form-submission.schema.js';

interface Answer {
  key: string;
  label: string;
  value: string;
}

/** Settings row for a form, created with defaults the first time the form is submitted. */
const settingFor = (formKey: string, formName: string) =>
  FormSetting.findOneAndUpdate(
    { formKey },
    {
      $set: { formName },
      $setOnInsert: { webhookUrl: env.FORMS_DEFAULT_WEBHOOK_URL ?? '', webhookEnabled: true },
    },
    { upsert: true, new: true },
  ).lean();

/** `file` is the optional multipart `attachment`; it is written only after the body passed validation. */
const submit = async (input: FormSubmissionInput, meta: RequestMeta, file?: IncomingAttachment) => {
  const { website, pageUrl, vid, ...rest } = input;
  // A nationality answer also gets its country as a separate answer (DB, inbox, email and webhooks).
  const fields = { ...rest, fields: withNationalityCountry(rest.fields) };
  if (website) {
    const spam = await FormSubmission.create({
      ...fields,
      ...meta,
      pageUrl: pageUrl ?? meta.pageUrl,
      status: 'spam',
    });
    return { id: String(spam._id) };
  }
  const attachment = file ? await storeAttachment(file) : undefined;
  let submission;
  try {
    submission = await FormSubmission.create({
      ...fields,
      ...meta,
      pageUrl: pageUrl ?? meta.pageUrl,
      ...(attachment ? { attachment } : {}),
    });
  } catch (error) {
    await removeAttachment(attachment);
    throw error;
  }
  await markLead(vid, submission._id, 'form').catch(() => undefined);
  // CRM: the form's webhooks (Forms > Webhooks); the delivery result is saved on the submission.
  formWebhookService.dispatch(genericSource(submission.toObject()));
  const setting = await settingFor(submission.formKey, submission.formName);

  const to = setting.notifyEmail || env.NOTIFY_EMAIL;
  if (to) {
    const { html, text } = renderEmail({
      heading: `New submission: ${submission.formName}`,
      rows: [
        ...submission.fields.map((f): [string, string] => [f.label, f.value || '(empty)']),
        ...(attachment ? [['Attachment', attachmentSummary(attachment)] as [string, string]] : []),
      ],
    });
    await sendMail({ to, subject: `Website form: ${submission.formName}`, text, html });
  }
  return { id: String(submission._id) };
};

/** Sends the submission to the form's webhooks again; returns the new CRM status. */
const resend = async (id: string) => {
  const submission = await FormSubmission.findById(id).select('formKey').lean();
  if (!submission) throw AppError.notFound('Submission');
  return formWebhookService.sendSubmission(submission.formKey, id);
};

const listSettings = () => FormSetting.find().sort({ formName: 1 }).lean();

const updateSetting = async (formKey: string, input: FormSettingInput) =>
  FormSetting.findOneAndUpdate(
    { formKey },
    { $set: input, $setOnInsert: { formKey, ...(input.formName ? {} : { formName: formKey }) } },
    { upsert: true, new: true, runValidators: true },
  ).lean();

/** One row per form: counts from the submissions, merged with the form's settings (webhook, notification email). */
const listForms = async () => {
  const [groups, settings] = await Promise.all([
    FormSubmission.aggregate<{
      _id: string;
      formName: string;
      total: number;
      newCount: number;
      unread: number;
      lastAt: Date;
    }>([
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: '$formKey',
          formName: { $first: '$formName' },
          total: { $sum: 1 },
          newCount: { $sum: { $cond: [{ $eq: ['$status', 'new'] }, 1, 0] } },
          unread: { $sum: { $cond: [{ $eq: ['$isRead', false] }, 1, 0] } },
          lastAt: { $max: '$createdAt' },
        },
      },
    ]),
    FormSetting.find().lean(),
  ]);
  const settingByKey = new Map(settings.map((s) => [s.formKey, s]));
  const rows = groups.map((group) => {
    const setting = settingByKey.get(group._id);
    return {
      formKey: group._id,
      formName: setting?.formName || group.formName,
      total: group.total,
      new: group.newCount,
      unread: group.unread,
      lastAt: group.lastAt,
      webhookUrl: setting?.webhookUrl ?? '',
      webhookEnabled: setting?.webhookEnabled ?? true,
      notifyEmail: setting?.notifyEmail ?? '',
    };
  });
  // Forms that have settings but no submissions yet still get a row.
  for (const setting of settings) {
    if (groups.some((g) => g._id === setting.formKey)) continue;
    rows.push({
      formKey: setting.formKey,
      formName: setting.formName,
      total: 0,
      new: 0,
      unread: 0,
      lastAt: undefined as unknown as Date,
      webhookUrl: setting.webhookUrl ?? '',
      webhookEnabled: setting.webhookEnabled,
      notifyEmail: setting.notifyEmail ?? '',
    });
  }
  return rows.sort((a, b) => b.new - a.new || a.formName.localeCompare(b.formName));
};

const answersOf = (row: InboxRow) => (Array.isArray(row.fields) ? (row.fields as Answer[]) : []);

export const formSubmissionService = {
  submit,
  resend,
  listForms,
  listSettings,
  updateSetting,
  inbox: createInboxService(FormSubmission, {
    label: 'Submission',
    filterFields: ['formKey'],
    searchFields: ['formKey', 'formName', 'fields.value'],
    csvColumns: [
      { header: 'Form', value: (row) => row.formName },
      { header: 'Form key', value: (row) => row.formKey },
      {
        header: 'Answers',
        value: (row) =>
          answersOf(row)
            .map((f) => `${f.label}: ${f.value}`)
            .join('\n'),
      },
      attachmentColumn,
      ...triageColumns,
    ],
  }),
};
