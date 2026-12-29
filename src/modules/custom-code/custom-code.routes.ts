import { Router } from 'express';

import { requireRole } from '@/core/middleware/auth.js';

import { customCodeController } from './custom-code.controller.js';

/** /api/v1/custom-code: enabled snippets (placement + code) for the website to render on every public page. */
export const customCodePublicRoutes = Router().get('/', customCodeController.getPublic);

/** /api/v1/admin/custom-code: list and save the snippets (admin and above, like the rest of Site Settings). */
export const customCodeAdminRoutes = Router()
  .use(requireRole('admin'))
  .get('/', customCodeController.getAdmin)
  .put('/', customCodeController.update);
