import { AppError } from '@/core/http/app-error.js';
import { logger } from '@/core/logger.js';
import { ghlConfigured, ghlDriver } from '@/services/storage/ghl.js';
import { type StorageDriver, type StorageDriverName, storage as localStorage } from '@/services/storage/storage.js';

import { StorageSetting } from './storage-settings.model.js';

const KEY = 'storage';
/** Used until an admin saves a choice. */
export const DEFAULT_DRIVER: StorageDriverName = 'ghl';
const CACHE_MS = 30_000;
/** Library folders whose uploads are always stored locally, whatever the setting (SEO images stay on our server). */
export const LOCAL_ONLY_FOLDERS = ['website-images/seo-images'];
const isLocalOnly = (folder: string | undefined) =>
  Boolean(folder) && LOCAL_ONLY_FOLDERS.some((f) => folder === f || folder!.startsWith(`${f}/`));

const drivers: Record<StorageDriverName, StorageDriver> = { local: localStorage, ghl: ghlDriver() };

let cached: { driver: StorageDriverName; at: number } | null = null;

const selected = async (): Promise<StorageDriverName> => {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.driver;
  const doc = await StorageSetting.findOne({ key: KEY }).lean();
  const driver = (doc?.driver as StorageDriverName | undefined) ?? DEFAULT_DRIVER;
  cached = { driver, at: Date.now() };
  return driver;
};

/** GHL needs its env credentials; without them uploads fall back to local disk instead of failing. */
const effective = (driver: StorageDriverName): StorageDriverName =>
  driver === 'ghl' && !ghlConfigured() ? 'local' : driver;

/** Driver new media uploads go to: local for LOCAL_ONLY_FOLDERS, otherwise the saved setting. */
const activeDriver = async (folder?: string): Promise<StorageDriver> => {
  if (isLocalOnly(folder)) return drivers.local;
  const choice = await selected();
  const name = effective(choice);
  if (name !== choice) logger.warn('GoHighLevel media storage is selected but not configured; storing locally');
  return drivers[name];
};

/** Driver that stored an existing record (deletes always go back to it). */
const driverFor = (name: string | null | undefined): StorageDriver =>
  name === 'ghl' ? drivers.ghl : drivers.local;

const get = async () => {
  const doc = await StorageSetting.findOne({ key: KEY }).lean();
  const driver = (doc?.driver as StorageDriverName | undefined) ?? DEFAULT_DRIVER;
  return {
    driver,
    effectiveDriver: effective(driver),
    ghlConfigured: ghlConfigured(),
    isDefault: !doc,
    localOnlyFolders: LOCAL_ONLY_FOLDERS,
    updatedAt: doc?.updatedAt ?? null,
  };
};

const update = async (driver: StorageDriverName, userId: string) => {
  if (driver === 'ghl' && !ghlConfigured()) {
    throw AppError.badRequest('GoHighLevel media storage is not configured on the server (GHL_PIT_TOKEN, GHL_LOCATION_ID)');
  }
  await StorageSetting.updateOne(
    { key: KEY },
    { $set: { driver, updatedBy: userId }, $setOnInsert: { key: KEY } },
    { upsert: true, runValidators: true },
  );
  cached = null;
  return get();
};

export const storageSettingsService = { get, update, activeDriver, driverFor };
