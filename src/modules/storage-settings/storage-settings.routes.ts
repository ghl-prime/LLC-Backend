import { Router } from 'express';

import { requireRole } from '@/core/middleware/auth.js';

import { storageSettingsController } from './storage-settings.controller.js';

/** /api/v1/admin/storage-settings — where new media uploads are stored (admin and above). */
export const storageSettingsAdminRoutes = Router()
  .use(requireRole('admin'))
  .get('/', storageSettingsController.get)
  .put('/', storageSettingsController.update);
