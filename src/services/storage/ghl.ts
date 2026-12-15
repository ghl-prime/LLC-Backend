import { env } from '@/config/env.js';

import type { StorageDriver } from './storage.js';

/**
 * GoHighLevel media library (Media Storage API). Files are uploaded to the location set by GHL_LOCATION_ID and served
 * publicly from files.leadconnectorhq.com; the record keeps GHL's fileId as its key for deletion.
 *
 *   POST   /medias/upload-file?altType=location&altId=<location>  multipart: file, name, parentId → { fileId, url }
 *   DELETE /medias/<fileId>?altType=location&altId=<location>
 *   GET    /medias/files?type=folder&parentId=…                   folder lookup
 *   POST   /medias/folder { altId, altType, name, parentId }      folder create
 *
 * `dir` (a media-library folder path such as `website-images/gallery-images`) is mirrored as nested GHL folders, found
 * by name or created on first use. GHL cannot move a file between folders afterwards, so the folder is fixed at upload.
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

const folderIds = new Map<string, string>();

interface GhlFolder {
  _id?: string;
  id?: string;
  name?: string;
  parentId?: string | null;
  deleted?: boolean;
}

const findFolder = async (name: string, parentId: string | undefined): Promise<string | undefined> => {
  const url = new URL(endpoint('/medias/files'));
  url.searchParams.set('type', 'folder');
  url.searchParams.set('sortBy', 'createdAt');
  url.searchParams.set('sortOrder', 'asc');
  url.searchParams.set('query', name);
  url.searchParams.set('limit', '100');
  if (parentId) url.searchParams.set('parentId', parentId);
  const response = await fetch(url, { headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw await failure('folder lookup', response);
  const { files = [] } = (await response.json()) as { files?: GhlFolder[] };
  const match = files.find(
    (f) => f.name === name && !f.deleted && (parentId ? f.parentId === parentId : !f.parentId),
  );
  return match?._id ?? match?.id;
};

const createFolder = async (name: string, parentId: string | undefined): Promise<string> => {
  const response = await fetch(`${env.GHL_API_URL.replace(/\/+$/, '')}/medias/folder`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ altId: env.GHL_LOCATION_ID, altType: 'location', name, ...(parentId ? { parentId } : {}) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw await failure('folder create', response);
  const folder = (await response.json()) as GhlFolder;
  const id = folder._id ?? folder.id;
  if (!id) throw new Error('GoHighLevel folder create returned no id');
  return id;
};

/** GHL folder id for a `a/b/c` path, creating missing folders; undefined for the root. */
export const ghlFolderId = async (dir: string | undefined): Promise<string | undefined> => {
  const parts = (dir ?? '').split('/').map((p) => p.trim()).filter(Boolean);
  let parentId: string | undefined;
  let path = '';
  for (const name of parts) {
    path = path ? `${path}/${name}` : name;
    let id = folderIds.get(path);
    if (!id) {
      id = (await findFolder(name, parentId)) ?? (await createFolder(name, parentId));
      folderIds.set(path, id);
    }
    parentId = id;
  }
  return parentId;
};

const failure = async (action: string, response: Response): Promise<Error> => {
  const body = (await response.text().catch(() => '')).slice(0, 300);
  return new Error(`GoHighLevel media ${action} failed (HTTP ${response.status})${body ? `: ${body}` : ''}`);
};

export const ghlDriver = (): StorageDriver => ({
  name: 'ghl',
  async put({ buffer, filename, mimetype, dir }) {
    if (!ghlConfigured()) throw new Error('GoHighLevel media storage is not configured (GHL_PIT_TOKEN, GHL_LOCATION_ID)');
    if (buffer.length > MAX_BYTES) throw new Error('GoHighLevel media storage accepts files up to 25 MB');
    const parentId = await ghlFolderId(dir);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type: mimetype }), filename);
    form.append('name', filename);
    if (parentId) form.append('parentId', parentId);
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
