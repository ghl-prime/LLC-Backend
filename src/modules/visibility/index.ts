import { logger } from '@/core/logger.js';

import { createRunner } from './runner.js';
import { createScheduler, type Scheduler } from './scheduler.js';
import { createMongoStore } from './store/mongo-store.js';
import { createEnvProviders, loadVisibilityConfig } from './visibility.config.js';
import { createVisibilityRoutes } from './visibility.routes.js';
import { createVisibilityService, type VisibilityService } from './visibility.service.js';

/** Default wiring (Mongoose store, env-configured providers, global fetch), built on first use. */
interface Container {
  service: VisibilityService;
  scheduler: Scheduler;
  shutdown: () => void;
}

let container: Container | undefined;

const getContainer = (): Container => {
  if (!container) {
    const store = createMongoStore();
    const config = loadVisibilityConfig();
    const providers = createEnvProviders();
    const runner = createRunner({ store, providers, config, logger });
    const service = createVisibilityService({ store, providers, config, runner });
    const scheduler = createScheduler({
      store,
      runner,
      effectiveSchedule: service.effectiveSchedule,
      logger,
    });
    container = { service, scheduler, shutdown: runner.shutdown };
  }
  return container;
};

/** Express router mounted at /api/v1/admin/visibility (see routes/v1.ts). */
export const visibilityAdminRoutes = createVisibilityRoutes(() => getContainer().service);

/** Starts the in-process scheduler (stale-run recovery + optional weekly run). Call after the DB is connected. */
export const startVisibility = (): void => {
  getContainer().scheduler.start();
};

/** Stops the scheduler and asks a running run to stop after its current check (it is marked interrupted, resumable). */
export const stopVisibility = (): void => {
  if (!container) return;
  container.scheduler.stop();
  container.shutdown();
};
