import { z } from 'zod';

import { idParams, objectId, pagination } from '@/core/validation/common.js';

import { TRANSFORMS } from './form-webhook.payload.js';

const formKey = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/, 'Pick a form')
  .max(80);

/** Body key path: letters, numbers, `_ - $ @ space`, dots for nesting. */
const target = z
  .string()
  .trim()
  .min(1, 'Key is required')
  .max(200)
  .refine((v) => !/(^|\.)(__proto__|prototype|constructor)(\.|$)/.test(v), 'Reserved key')
  .refine((v) => !/^\.|\.\.|\.$/.test(v), 'Dots separate nested keys; remove empty parts');

const source = z
  .string()
  .trim()
  .max(120)
  .regex(/^(template|field:.+|meta:[a-zA-Z]+)$/, 'Pick a source field');

const mapping = z.object({
  source,
  target,
  value: z.string().max(2000).default(''),
  transform: z.enum(TRANSFORMS).default('none'),
  enabled: z.boolean().default(true),
});

/** HTTP header names are tokens; hop-by-hop and computed headers are refused. */
const RESERVED_HEADERS = /^(host|content-length|content-type|connection|transfer-encoding|x-llc-.*)$/i;
const header = z.object({
  key: z
    .string()
    .trim()
    .min(1, 'Header name is required')
    .max(100)
    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, 'Not a valid header name')
    .refine((v) => !RESERVED_HEADERS.test(v), 'This header is set automatically'),
  value: z
    .string()
    .max(2000)
    .refine((v) => !/[\r\n]/.test(v), 'No line breaks in header values'),
});

const url = z
  .url('Enter a full URL starting with https://')
  .max(2000)
  .refine((v) => /^https?:\/\//i.test(v), 'Only http(s) URLs are supported');

const payload = z.object({
  mode: z.enum(['all', 'custom']).default('all'),
  keyStyle: z.enum(['key', 'label']).default('key'),
  includeMeta: z.boolean().default(true),
  skipEmpty: z.boolean().default(false),
  mappings: z.array(mapping).max(200).default([]),
});

const webhookBody = z.object({
  name: z.string().trim().min(1, 'Give the webhook a name').max(120),
  formKey,
  url,
  method: z.enum(['POST', 'PUT', 'PATCH']).default('POST'),
  format: z.enum(['json', 'form']).default('json'),
  enabled: z.boolean().default(true),
  headers: z.array(header).max(20).default([]),
  secret: z.string().max(200).default(''),
  payload: payload.default({
    mode: 'all',
    keyStyle: 'key',
    includeMeta: true,
    skipEmpty: false,
    mappings: [],
  }),
});

export const formWebhookSchemas = {
  list: { query: z.object({ formKey: formKey.optional() }) },
  byId: { params: idParams },
  create: { body: webhookBody },
  update: { params: idParams, body: webhookBody.partial().strict() },
  /** Preview the body a (possibly unsaved) config would send, from a submission or sample data. */
  preview: {
    body: z.object({
      formKey,
      format: z.enum(['json', 'form']).default('json'),
      payload,
      submissionId: objectId.optional(),
    }),
  },
  test: { params: idParams, body: z.object({ submissionId: objectId.optional() }).default({}) },
  deliveries: { params: idParams, query: pagination(20, 100) },
  redeliver: { params: z.object({ deliveryId: objectId }) },
  sendSubmission: {
    params: z.object({ formKey: z.string().trim().min(1).max(100), submissionId: objectId }),
  },
};

export type FormWebhookInput = z.infer<typeof webhookBody>;
export type FormWebhookUpdate = z.infer<typeof formWebhookSchemas.update.body>;
export type PreviewInput = z.infer<typeof formWebhookSchemas.preview.body>;
