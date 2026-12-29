import { endpoint } from '@/core/http/endpoint.js';
import { currentUserId } from '@/core/middleware/auth.js';

import { customCodeSchemas } from './custom-code.schema.js';
import { customCodeService } from './custom-code.service.js';

export const customCodeController = {
  getPublic: endpoint({}, async () => ({ data: await customCodeService.publicList() })),
  getAdmin: endpoint({}, async () => ({ data: await customCodeService.view() })),
  update: endpoint(customCodeSchemas.update, async ({ body, req }) => ({
    message: 'Custom code saved',
    data: await customCodeService.update(body, currentUserId(req)),
  })),
};
