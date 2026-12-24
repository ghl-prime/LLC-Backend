import { Router } from 'express';

import { requireRole } from '@/core/middleware/auth.js';

import { mailSettingsController } from './mail-settings.controller.js';

/** /api/v1/admin/mail-settings: the outgoing mail server, plus a test email (admin and above). */
export const mailSettingsAdminRoutes = Router()
  .use(requireRole('admin'))
  .get('/', mailSettingsController.get)
  .put('/', mailSettingsController.update)
  .post('/test', mailSettingsController.test);
