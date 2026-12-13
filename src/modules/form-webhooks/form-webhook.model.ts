import { type InferSchemaType, Schema, model } from 'mongoose';

import { TRANSFORMS } from './form-webhook.payload.js';

/**
 * Collection `formwebhooks`: outgoing webhook connections, any number per form. Each has its own URL, method, headers,
 * optional HMAC signing secret and payload mapping (send every answer, or chosen fields under custom keys).
 */
const mappingSchema = new Schema(
  {
    source: { type: String, required: true, trim: true },
    target: { type: String, required: true, trim: true },
    value: { type: String, default: '' },
    transform: { type: String, enum: TRANSFORMS, default: 'none' },
    enabled: { type: Boolean, default: true },
  },
  { _id: false },
);

const headerSchema = new Schema(
  { key: { type: String, required: true, trim: true }, value: { type: String, default: '' } },
  { _id: false },
);

const formWebhookSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    formKey: { type: String, required: true, trim: true, index: true },
    url: { type: String, required: true, trim: true },
    method: { type: String, enum: ['POST', 'PUT', 'PATCH'], default: 'POST' },
    format: { type: String, enum: ['json', 'form'], default: 'json' },
    enabled: { type: Boolean, default: true },
    headers: { type: [headerSchema], default: [] },
    /** When set, each request carries `X-LLC-Signature: sha256=<hmac of timestamp.body>`. */
    secret: { type: String, default: '' },
    payload: {
      mode: { type: String, enum: ['all', 'custom'], default: 'all' },
      keyStyle: { type: String, enum: ['key', 'label'], default: 'key' },
      includeMeta: { type: Boolean, default: true },
      skipEmpty: { type: Boolean, default: false },
      mappings: { type: [mappingSchema], default: [] },
    },
    stats: {
      success: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      lastStatus: { type: String, enum: ['success', 'failed', null], default: null },
      lastStatusCode: { type: Number, default: null },
      lastError: { type: String, default: '' },
      lastDeliveredAt: { type: Date, default: null },
    },
  },
  { timestamps: true, versionKey: false },
);

export type FormWebhookRecord = InferSchemaType<typeof formWebhookSchema> & { _id: unknown };
export const FormWebhook = model('FormWebhook', formWebhookSchema);

/** Collection `formwebhookdeliveries`: one row per delivery (with retries counted in `attempts`), kept 30 days. */
const deliverySchema = new Schema(
  {
    webhookId: { type: Schema.Types.ObjectId, required: true, index: true },
    formKey: { type: String, required: true },
    submissionId: { type: String, default: '' },
    trigger: { type: String, enum: ['submission', 'test', 'redeliver'], default: 'submission' },
    status: { type: String, enum: ['success', 'failed'], required: true },
    statusCode: { type: Number, default: null },
    attempts: { type: Number, default: 1 },
    durationMs: { type: Number, default: 0 },
    url: { type: String, default: '' },
    method: { type: String, default: 'POST' },
    requestBody: { type: String, default: '' },
    responseBody: { type: String, default: '' },
    error: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
deliverySchema.index({ webhookId: 1, createdAt: -1 });
deliverySchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });

export const FormWebhookDelivery = model('FormWebhookDelivery', deliverySchema);
