import { env } from '@/config/env.js';

import { buildBusinessProfile, type BusinessProfile } from './parsing/domain.js';
import { createBingProvider } from './providers/bing.js';
import { createBraveProvider } from './providers/brave.js';
import { createGeminiProvider } from './providers/gemini.js';
import { createGscProvider } from './providers/gsc.js';
import type { FetchLike, VisibilityProvider } from './providers/types.js';
import { parseQuotaOverrides, type QuotaLimits } from './quota.js';
import { isValidTimezone, parseDayOfWeek } from './schedule.js';
import type { AutoProviderId, ProviderId } from './visibility.constants.js';
import type { ScheduleSettings } from './visibility.types.js';

/** Runtime configuration of the tracker, derived from env (one place so tests can supply their own). */
export interface VisibilityConfig {
  profile: BusinessProfile;
  requestTimeoutMs: number;
  maxRetries: number;
  lockTtlMs: number;
  quotaOverrides: Partial<Record<ProviderId, QuotaLimits>>;
  scheduleDefaults: ScheduleSettings;
  /** Secret values to scrub from stored/logged text. */
  secrets: string[];
}

export const loadVisibilityConfig = (): VisibilityConfig => ({
  profile: buildBusinessProfile(env.BUSINESS_DOMAIN, env.BUSINESS_NAMES),
  requestTimeoutMs: env.VISIBILITY_REQUEST_TIMEOUT_MS,
  maxRetries: env.VISIBILITY_MAX_RETRIES,
  lockTtlMs: env.VISIBILITY_LOCK_TTL_SECONDS * 1000,
  quotaOverrides: parseQuotaOverrides(env.VISIBILITY_QUOTA_LIMITS),
  scheduleDefaults: {
    enabled: env.VISIBILITY_SCHEDULE_ENABLED,
    dayOfWeek: parseDayOfWeek(env.VISIBILITY_SCHEDULE_DAY),
    hour: env.VISIBILITY_SCHEDULE_HOUR,
    timezone: isValidTimezone(env.VISIBILITY_SCHEDULE_TIMEZONE)
      ? env.VISIBILITY_SCHEDULE_TIMEZONE
      : 'Europe/London',
  },
  secrets: [
    env.GEMINI_API_KEY,
    env.SEARCH_API_KEY,
    env.GSC_PRIVATE_KEY,
    env.GSC_CLIENT_EMAIL,
    env.BING_WEBMASTER_API_KEY,
  ].filter((value): value is string => Boolean(value)),
});

export const createEnvProviders = (
  fetchImpl: FetchLike = fetch,
): Record<AutoProviderId, VisibilityProvider> => {
  const deps = { fetch: fetchImpl };
  return {
    gemini: createGeminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }, deps),
    brave: createBraveProvider({ apiKey: env.SEARCH_API_KEY }, deps),
    gsc: createGscProvider(
      { siteUrl: env.GSC_SITE_URL, clientEmail: env.GSC_CLIENT_EMAIL, privateKey: env.GSC_PRIVATE_KEY },
      deps,
    ),
    bing: createBingProvider(
      {
        apiKey: env.BING_WEBMASTER_API_KEY,
        siteUrl: env.BING_WEBMASTER_SITE_URL ?? `https://${env.BUSINESS_DOMAIN}/`,
      },
      deps,
    ),
  };
};
