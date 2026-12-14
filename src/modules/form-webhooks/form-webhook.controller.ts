import { endpoint } from '@/core/http/endpoint.js';

import { META_FIELDS, TRANSFORMS } from './form-webhook.payload.js';
import { formWebhookSchemas } from './form-webhook.schema.js';
import { formWebhookService } from './form-webhook.service.js';

export const formWebhookController = {
  /** Forms that can be connected, their fields, the submission-detail fields and value transforms. */
  catalog: endpoint({}, async () => ({
    data: {
      forms: await formWebhookService.catalog(),
      metaFields: META_FIELDS,
      transforms: TRANSFORMS,
      counts: await formWebhookService.countsByForm(),
    },
  })),
  list: endpoint(formWebhookSchemas.list, async ({ query }) => ({
    data: await formWebhookService.list(query.formKey),
  })),
  get: endpoint(formWebhookSchemas.byId, async ({ params }) => ({
    data: await formWebhookService.get(params.id),
  })),
  create: endpoint(formWebhookSchemas.create, async ({ body }) => ({
    status: 201,
    message: 'Webhook created',
    data: await formWebhookService.create(body),
  })),
  update: endpoint(formWebhookSchemas.update, async ({ params, body }) => ({
    message: 'Webhook saved',
    data: await formWebhookService.update(params.id, body),
  })),
  remove: endpoint(formWebhookSchemas.byId, async ({ params }) => {
    await formWebhookService.remove(params.id);
    return { message: 'Webhook deleted', data: null };
  }),
  preview: endpoint(formWebhookSchemas.preview, async ({ body }) => ({
    data: await formWebhookService.preview(body),
  })),
  test: endpoint(formWebhookSchemas.test, async ({ params, body }) => {
    const result = await formWebhookService.test(params.id, body.submissionId);
    return {
      message: result.delivery.status === 'success' ? 'Test delivered' : 'Test delivery failed',
      data: result,
    };
  }),
  deliveries: endpoint(formWebhookSchemas.deliveries, async ({ params, query }) => {
    const { items, meta } = await formWebhookService.deliveries(params.id, query.page, query.limit);
    return { data: items, meta };
  }),
  /** "Send to CRM again" for one stored submission of any form; returns its new CRM status. */
  sendSubmission: endpoint(formWebhookSchemas.sendSubmission, async ({ params }) => {
    const webhook = await formWebhookService.sendSubmission(params.formKey, params.submissionId);
    return {
      message:
        webhook.status === 'sent'
          ? 'Sent to CRM'
          : webhook.status === 'skipped'
            ? 'No webhook connected'
            : 'CRM delivery failed',
      data: webhook,
    };
  }),
  redeliver: endpoint(formWebhookSchemas.redeliver, async ({ params }) => {
    const delivery = await formWebhookService.redeliver(params.deliveryId);
    return { message: delivery.status === 'success' ? 'Delivered' : 'Delivery failed', data: delivery };
  }),
};
