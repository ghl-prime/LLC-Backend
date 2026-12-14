import { Router } from 'express';

import { formWebhookController } from './form-webhook.controller.js';

/** /api/v1/admin/form-webhooks — admin and above (sends personal data out). Fixed paths come before /:id. */
export const formWebhookAdminRoutes = Router()
  .get('/catalog', formWebhookController.catalog)
  .post('/preview', formWebhookController.preview)
  .post('/deliveries/:deliveryId/redeliver', formWebhookController.redeliver)
  .post('/submissions/:formKey/:submissionId/send', formWebhookController.sendSubmission)
  .get('/', formWebhookController.list)
  .post('/', formWebhookController.create)
  .get('/:id', formWebhookController.get)
  .patch('/:id', formWebhookController.update)
  .delete('/:id', formWebhookController.remove)
  .post('/:id/test', formWebhookController.test)
  .get('/:id/deliveries', formWebhookController.deliveries);
