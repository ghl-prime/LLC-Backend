import { endpoint } from '@/core/http/endpoint.js';

import { intakeSchemas } from './intake.schema.js';
import { intakeService } from './intake.service.js';

export const intakeController = {
  listPublic: endpoint({}, async () => ({ data: await intakeService.listPublic() })),
  listAdmin: endpoint({}, async () => ({ data: await intakeService.listAdmin() })),
  create: endpoint(intakeSchemas.create, async ({ body }) => ({
    status: 201,
    message: 'Intake added',
    data: await intakeService.create(body),
  })),
  update: endpoint(intakeSchemas.update, async ({ params, body }) => ({
    message: 'Intake saved',
    data: await intakeService.update(params.id, body),
  })),
  remove: endpoint(intakeSchemas.byId, async ({ params }) => {
    await intakeService.remove(params.id);
    return { message: 'Intake deleted', data: null };
  }),
};
