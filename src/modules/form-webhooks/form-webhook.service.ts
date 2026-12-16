import { createHmac, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { isValidObjectId } from 'mongoose';

import { isProduction } from '@/config/env.js';
import { AppError } from '@/core/http/app-error.js';
import { logger } from '@/core/logger.js';
import { CareerEnquiry } from '@/modules/career-enquiries/career-enquiry.model.js';
import { Contact } from '@/modules/contact/contact.model.js';
import { FormSubmission } from '@/modules/form-submissions/form-submission.model.js';

import { withAddressParts } from './form-webhook.address.js';
import { FormWebhook, FormWebhookDelivery, type FormWebhookRecord } from './form-webhook.model.js';
import {
  type Payload,
  type PayloadConfig,
  type WebhookSource,
  buildPayload,
  toFormEncoded,
} from './form-webhook.payload.js';
import type { FormWebhookInput, FormWebhookUpdate, PreviewInput } from './form-webhook.schema.js';
import {
  CAREER_FORM_KEY,
  CONTACT_FORM_KEY,
  findCatalogForm,
  listCatalog,
  loadSource,
  sampleSource,
} from './form-webhook.sources.js';

const TIMEOUT_MS = 10_000;
/** Delays before the 2nd and 3rd attempt; retried on network errors, 408, 429 and 5xx. */
const RETRY_DELAYS_MS = [2_000, 8_000];
const MAX_LOGGED_BODY = 20_000;
const MAX_LOGGED_RESPONSE = 2_000;

type Trigger = 'submission' | 'test' | 'redeliver';

/* ------------------------------------------------------------ SSRF guard */

const isPrivateAddress = (address: string): boolean => {
  if (isIP(address) === 6) {
    const a = address.toLowerCase();
    if (a.startsWith('::ffff:')) return isPrivateAddress(a.slice(7));
    return a === '::1' || a === '::' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80');
  }
  const [a = 0, b = 0] = address.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
};

/** In production, webhooks may only reach public addresses (no localhost, LAN or cloud metadata endpoints). */
const assertPublicTarget = async (url: string) => {
  if (!isProduction) return;
  const { hostname } = new URL(url);
  const host = hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
  if (!addresses.length || addresses.some(isPrivateAddress))
    throw new Error('Webhook URL points to a private or local network address');
};

/* -------------------------------------------------------------- delivery */

interface Built {
  body: string;
  contentType: string;
  payload: Payload;
}

const build = (format: 'json' | 'form', config: PayloadConfig, source: WebhookSource): Built => {
  const payload = buildPayload(config, source);
  return format === 'form'
    ? { payload, body: toFormEncoded(payload), contentType: 'application/x-www-form-urlencoded' }
    : { payload, body: JSON.stringify(payload), contentType: 'application/json' };
};

interface AttemptResult {
  ok: boolean;
  statusCode: number | null;
  responseBody: string;
  error: string;
  retryable: boolean;
}

const attempt = async (hook: FormWebhookRecord, built: Built, deliveryId: string): Promise<AttemptResult> => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    'Content-Type': built.contentType,
    'User-Agent': 'LLC-Webhooks/1.0',
    'X-LLC-Event': 'form.submitted',
    'X-LLC-Delivery': deliveryId,
    'X-LLC-Timestamp': timestamp,
  };
  for (const h of hook.headers ?? []) if (h.key) headers[h.key] = h.value ?? '';
  if (hook.secret)
    headers['X-LLC-Signature'] =
      `sha256=${createHmac('sha256', hook.secret).update(`${timestamp}.${built.body}`).digest('hex')}`;
  try {
    await assertPublicTarget(hook.url);
    const response = await fetch(hook.url, {
      method: hook.method ?? 'POST',
      headers,
      body: built.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const responseBody = (await response.text().catch(() => '')).slice(0, MAX_LOGGED_RESPONSE);
    const ok = response.status >= 200 && response.status < 300;
    return {
      ok,
      statusCode: response.status,
      responseBody,
      error: ok ? '' : `HTTP ${response.status}`,
      retryable: response.status === 408 || response.status === 429 || response.status >= 500,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.name === 'TimeoutError'
          ? `Timed out after ${TIMEOUT_MS / 1000}s`
          : error.message
        : String(error);
    return {
      ok: false,
      statusCode: null,
      responseBody: '',
      error: message,
      retryable: !message.includes('private'),
    };
  }
};

/** Sends one webhook (with retries when `retry`), logs the delivery and updates the webhook's stats. */
const deliver = async (hook: FormWebhookRecord, raw: WebhookSource, trigger: Trigger, retry: boolean) => {
  // Address answers are split into street / city / state / zip for every form that has them.
  const source = await withAddressParts(raw);
  const built = build(hook.format ?? 'json', hook.payload as PayloadConfig, source);
  const deliveryId = randomUUID();
  const started = Date.now();
  let result = await attempt(hook, built, deliveryId);
  let attempts = 1;
  if (retry) {
    for (const delay of RETRY_DELAYS_MS) {
      if (result.ok || !result.retryable) break;
      await sleep(delay);
      result = await attempt(hook, built, deliveryId);
      attempts += 1;
    }
  }
  const status = result.ok ? 'success' : 'failed';
  const [delivery] = await Promise.all([
    FormWebhookDelivery.create({
      webhookId: hook._id,
      formKey: source.formKey,
      submissionId: source.meta.submissionId,
      trigger,
      status,
      statusCode: result.statusCode,
      attempts,
      durationMs: Date.now() - started,
      url: hook.url,
      method: hook.method ?? 'POST',
      requestBody: built.body.slice(0, MAX_LOGGED_BODY),
      responseBody: result.responseBody,
      error: result.error,
    }),
    FormWebhook.updateOne(
      { _id: hook._id },
      {
        $inc: { [result.ok ? 'stats.success' : 'stats.failed']: 1 },
        $set: {
          'stats.lastStatus': status,
          'stats.lastStatusCode': result.statusCode,
          'stats.lastError': result.error,
          'stats.lastDeliveredAt': new Date(),
        },
      },
    ),
  ]);
  if (!result.ok)
    logger.warn({ webhookId: String(hook._id), error: result.error }, 'Form webhook delivery failed');
  return { ...delivery.toObject(), attempts };
};

/* ------------------------------------------- CRM status on the submission */

type Delivered = Awaited<ReturnType<typeof deliver>>;

const submissionModel = (formKey: string) =>
  formKey === CONTACT_FORM_KEY ? Contact : formKey === CAREER_FORM_KEY ? CareerEnquiry : FormSubmission;

const setSubmissionWebhook = async (
  formKey: string,
  submissionId: string,
  webhook: Record<string, unknown>,
) => {
  if (!isValidObjectId(submissionId)) return;
  // Each collection has the same `webhook` sub-document (core/submissions.ts).
  await (submissionModel(formKey) as typeof Contact).updateOne({ _id: submissionId }, { $set: { webhook } });
};

/** The submission's CRM status from its deliveries: sent only when every connected webhook accepted it. */
const summarise = (hooks: FormWebhookRecord[], results: Delivered[]) => {
  const failed = results.find((r) => r.status !== 'success');
  const last = failed ?? results[results.length - 1];
  const now = new Date();
  if (!hooks.length)
    return {
      status: 'skipped',
      error: 'No webhook is switched on for this form',
      hooks: 0,
      delivered: 0,
      lastTriedAt: now,
    };
  return {
    status: failed ? 'failed' : 'sent',
    url: last?.url ?? hooks[0]?.url ?? '',
    statusCode: last?.statusCode ?? null,
    error: failed ? failed.error || `HTTP ${String(failed.statusCode)}` : '',
    hooks: hooks.length,
    delivered: results.filter((r) => r.status === 'success').length,
    attempts: results.reduce((sum, r) => sum + (r.attempts ?? 1), 0),
    lastTriedAt: now,
    ...(failed ? {} : { sentAt: now }),
  };
};

/**
 * Forms whose submissions also go to another form's webhooks: Contact us messages are sent to the Free Consultation
 * webhooks too, so the CRM gets every lead from one place.
 */
const SHARED_WEBHOOKS: Record<string, string> = { [CONTACT_FORM_KEY]: 'free-consultation' };

/** A contact message in the Free Consultation shape (phone -> mobile, terms -> consent), so its webhook mappings work. */
const asConsultation = (source: WebhookSource): WebhookSource => {
  const value = (key: string) => source.fields.find((f) => f.key === key)?.value ?? '';
  return {
    ...source,
    fields: [
      { key: 'fullName', label: 'Full name', value: value('fullName') },
      { key: 'mobile', label: 'Mobile number', value: value('phone') },
      { key: 'email', label: 'Email', value: value('email') },
      { key: 'nationality', label: 'Nationality', value: '' },
      { key: 'country', label: 'Country', value: '' },
      { key: 'startYear', label: 'Start year', value: '' },
      { key: 'intake', label: 'Intake', value: '' },
      { key: 'consent', label: 'Agreed to terms and privacy policy', value: value('agreedToTerms') },
      { key: 'subject', label: 'Subject', value: value('subject') },
      { key: 'message', label: 'Message', value: value('message') },
    ],
  };
};

/** The enabled webhooks a submission goes to, each with the source in the shape that webhook expects. */
const targetsFor = async (source: WebhookSource) => {
  const own = await FormWebhook.find({ formKey: source.formKey, enabled: true }).lean<FormWebhookRecord[]>();
  const targets = own.map((hook) => ({ hook, source }));
  const sharedKey = SHARED_WEBHOOKS[source.formKey];
  if (sharedKey) {
    const shared = await FormWebhook.find({ formKey: sharedKey, enabled: true }).lean<FormWebhookRecord[]>();
    const urls = new Set(own.map((hook) => hook.url));
    const view = asConsultation(source);
    // A URL already connected to the form itself is not sent twice.
    for (const hook of shared) if (!urls.has(hook.url)) targets.push({ hook, source: view });
  }
  return targets;
};

/** Sends a submission to every enabled webhook of its form and saves the CRM status on the submission. */
const sendToCrm = async (source: WebhookSource, trigger: Trigger, retry: boolean) => {
  const targets = await targetsFor(source);
  const hooks = targets.map((t) => t.hook);
  const id = source.meta.submissionId;
  if (hooks.length)
    await setSubmissionWebhook(source.formKey, id, {
      status: 'pending',
      hooks: hooks.length,
      lastTriedAt: new Date(),
    });
  const settled = await Promise.allSettled(targets.map((t) => deliver(t.hook, t.source, trigger, retry)));
  const results = settled.map((r, i) =>
    r.status === 'fulfilled'
      ? r.value
      : ({
          status: 'failed',
          error: r.reason instanceof Error ? r.reason.message : 'Delivery error',
          statusCode: null,
          url: hooks[i]?.url ?? '',
          attempts: 1,
        } as unknown as Delivered),
  );
  const webhook = summarise(hooks, results);
  await setSubmissionWebhook(source.formKey, id, webhook);
  return webhook;
};

/** Admin "Send to CRM again" for one stored submission. */
const sendSubmission = async (formKey: string, submissionId: string) => {
  const source = await loadSource(formKey, submissionId);
  if (!source) throw AppError.notFound('Submission');
  return sendToCrm(source, 'redeliver', false);
};

/**
 * Called by every form after a (non-spam) submission is stored. Runs in the background: never awaited by the request
 * and never throws, so a slow or broken webhook cannot fail or delay the visitor's form.
 */
const dispatch = (source: WebhookSource): void => {
  void sendToCrm(source, 'submission', true).catch((error: unknown) => {
    logger.error({ err: error, formKey: source.formKey }, 'Form webhook dispatch failed');
  });
};

/* ------------------------------------------------------------------ CRUD */

const getHook = async (id: string) => {
  const hook = await FormWebhook.findById(id).lean<FormWebhookRecord>();
  if (!hook) throw AppError.notFound('Webhook');
  return hook;
};

const list = (formKey?: string) =>
  FormWebhook.find(formKey ? { formKey } : {})
    .sort({ formKey: 1, createdAt: 1 })
    .lean();

const create = async (input: FormWebhookInput) => {
  if (!(await findCatalogForm(input.formKey))) throw AppError.badRequest('Unknown form');
  return (await FormWebhook.create(input)).toObject();
};

const update = async (id: string, input: FormWebhookUpdate) => {
  if (input.formKey && !(await findCatalogForm(input.formKey))) throw AppError.badRequest('Unknown form');
  const hook = await FormWebhook.findByIdAndUpdate(
    id,
    { $set: input },
    { new: true, runValidators: true },
  ).lean();
  if (!hook) throw AppError.notFound('Webhook');
  return hook;
};

const remove = async (id: string) => {
  const hook = await FormWebhook.findByIdAndDelete(id);
  if (!hook) throw AppError.notFound('Webhook');
  await FormWebhookDelivery.deleteMany({ webhookId: hook._id });
};

/* ------------------------------------------------- preview / test / logs */

/** Latest real submission (or the given one); falls back to sample values built from the form's fields. */
const sourceFor = async (formKey: string, submissionId?: string) => {
  const real = await loadSource(formKey, submissionId);
  if (real) return { source: real, sample: false };
  if (submissionId) throw AppError.notFound('Submission');
  const form = await findCatalogForm(formKey);
  if (!form) throw AppError.badRequest('Unknown form');
  return { source: sampleSource(form), sample: true };
};

const preview = async (input: PreviewInput) => {
  const found = await sourceFor(input.formKey, input.submissionId);
  const { sample } = found;
  const source = await withAddressParts(found.source);
  const built = build(input.format, input.payload, source);
  return {
    sample,
    submissionId: sample ? null : source.meta.submissionId,
    contentType: built.contentType,
    payload: built.payload,
    body: built.body,
    fields: source.fields,
  };
};

/** Sends one test request; `useSample` sends made-up values instead of the latest real submission. */
const test = async (id: string, submissionId?: string, useSample = false) => {
  const hook = await getHook(id);
  const form = useSample ? await findCatalogForm(hook.formKey) : null;
  if (useSample && !form) throw AppError.badRequest('Unknown form');
  const { source, sample } = form
    ? { source: sampleSource(form), sample: true }
    : await sourceFor(hook.formKey, submissionId);
  return { sample, delivery: await deliver(hook, source, 'test', false) };
};

const deliveries = async (id: string, page: number, limit: number) => {
  const filter = { webhookId: id };
  const [items, total] = await Promise.all([
    FormWebhookDelivery.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    FormWebhookDelivery.countDocuments(filter),
  ]);
  return { items, meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
};

/** Re-sends the delivery's submission with the webhook's current settings. */
const redeliver = async (deliveryId: string) => {
  const past = await FormWebhookDelivery.findById(deliveryId).lean();
  if (!past) throw AppError.notFound('Delivery');
  const hook = await getHook(String(past.webhookId));
  const { source } = await sourceFor(
    hook.formKey,
    past.submissionId && past.trigger !== 'test' ? past.submissionId : undefined,
  );
  const delivery = await deliver(hook, source, 'redeliver', false);
  if (past.submissionId && past.trigger !== 'test') {
    const hooks = await FormWebhook.find({ formKey: hook.formKey, enabled: true }).lean<
      FormWebhookRecord[]
    >();
    // A redelivery to one webhook settles the status only when it is the form's only webhook.
    if (hooks.length <= 1)
      await setSubmissionWebhook(hook.formKey, past.submissionId, summarise([hook], [delivery]));
  }
  return delivery;
};

/** Connected-webhook counts per form, for the Forms index. */
const countsByForm = async () => {
  const rows = await FormWebhook.aggregate<{ _id: string; total: number; enabled: number }>([
    { $group: { _id: '$formKey', total: { $sum: 1 }, enabled: { $sum: { $cond: ['$enabled', 1, 0] } } } },
  ]);
  return Object.fromEntries(rows.map((r) => [r._id, { total: r.total, enabled: r.enabled }]));
};

export const formWebhookService = {
  dispatch,
  sendSubmission,
  catalog: listCatalog,
  list,
  get: getHook,
  create,
  update,
  remove,
  preview,
  test,
  deliveries,
  redeliver,
  countsByForm,
};
