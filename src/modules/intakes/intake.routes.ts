import { Router } from 'express';

import { intakeController } from './intake.controller.js';

/** GET /api/v1/intakes: published intakes that have not ended (the website shows the one live now). */
export const intakePublicRoutes = Router().get('/', intakeController.listPublic);

/** /api/v1/admin/intakes: editor and above. */
export const intakeAdminRoutes = Router()
  .get('/', intakeController.listAdmin)
  .post('/', intakeController.create)
  .patch('/:id', intakeController.update)
  .delete('/:id', intakeController.remove);
