import { z } from 'zod';

export const storageDriverName = z.enum(['local', 'ghl']);

export const storageSettingsSchemas = {
  update: { body: z.object({ driver: storageDriverName }) },
};
