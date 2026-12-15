import { env } from '@/config/env.js';

import type { StorageDriver } from './storage.js';

/**
 * GoHighLevel media library (Media Storage API). Files are uploaded to the location set by GHL_LOCATION_ID and served
 * publicly from files.leadconnectorhq.com; the record keeps GHL's fileId as its key for deletion.
 *
 *   POST   /medias/upload-file?altType=location&altId=<location>  multipart: file, name → { fileId, url }
 *   DELETE /medias/<fileId>?altType=location&altId=<location>
 */
export const ghlConfigured = (): boolean => Boolean(env.GHL_PIT_TOKEN && env.GHL_LOCATION_ID);

const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

const endpoint = (path: string): string => {
  const url = new URL(`${env.GHL_API_URL.replace(/\/+$/, '')}${path}`);
  url.searchParams.set('altType', 'location');
  url.searchParams.set('altId', env.GHL_LOCATION_ID ?? '');
  return url.toString();
};

const headers = (): Record<string, string> => ({
  Authorization: `Bearer ${env.GHL_PIT_TOKEN ?? ''}`,
  Version: env.GHL_API_VERSION,
  Accept: 'application/json',
});

const failure = async (action: string, response: Response): Promise<Error> => {
  const body = (await response.text().catch(() => '')).slice(0, 300);
  return new Error(`GoHighLevel media ${action} failed (HTTP ${response.status})${body ? `: ${body}` : ''}`);
};

export const ghlDriver = (): StorageDriver => ({
  name: 'ghl',
  async put({ buffer, filename, mimetype }) {
    if (!ghlConfigured()) throw new Error('GoHighLevel media storage is not configured (GHL_PIT_TOKEN, GHL_LOCATION_ID)');
    if (buffer.length > MAX_BYTES) throw new Error('GoHighLevel media storage accepts files up to 25 MB');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mimetype }), filename);
    form.append('name', filename);
    const response = await fetch(endpoint('/medias/upload-file'), {
      method: 'POST',
      headers: headers(),
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw await failure('upload', response);
    const json = (await response.json()) as { fileId?: string; url?: string };
    if (!json.fileId || !json.url) throw new Error('GoHighLevel media upload returned no file id or url');
    return { key: json.fileId, url: json.url };
  },
  async remove(key) {
    if (!ghlConfigured()) throw new Error('GoHighLevel media storage is not configured');
    const response = await fetch(endpoint(`/medias/${encodeURIComponent(key)}`), {
      method: 'DELETE',
      headers: headers(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Already gone counts as removed.
    if (!response.ok && response.status !== 404) throw await failure('delete', response);
  },
});
