import { endpoint } from '@/core/http/endpoint.js';
import { currentUserId } from '@/core/middleware/auth.js';

import { storageSettingsSchemas } from './storage-settings.schema.js';
import { storageSettingsService } from './storage-settings.service.js';

export const storageSettingsController = {
  get: endpoint({}, async () => ({ data: await storageSettingsService.get() })),
  update: endpoint(storageSettingsSchemas.update, async ({ body, req }) => ({
    message: 'Storage setting saved',
    data: await storageSettingsService.update(body.driver, currentUserId(req)),
  })),
};
