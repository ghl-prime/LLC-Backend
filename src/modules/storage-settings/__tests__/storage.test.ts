import { afterEach, describe, expect, it, vi } from 'vitest';

import { ghlDriver } from '@/services/storage/ghl.js';

import { StorageSetting } from '../storage-settings.model.js';
import { storageSettingsService } from '../storage-settings.service.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ghlDriver', () => {
  it('uploads multipart to the location and returns fileId/url', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ fileId: 'f1', url: 'https://files.leadconnectorhq.com/file/f1/a.webp' }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const stored = await ghlDriver().put({ buffer: Buffer.from('x'), filename: 'a.webp', mimetype: 'image/webp' });
    expect(stored).toEqual({ key: 'f1', url: 'https://files.leadconnectorhq.com/file/f1/a.webp' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/medias/upload-file?altType=location&altId=test-location');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-pit-token');
    expect((init.headers as Record<string, string>).Version).toBe('2021-07-28');
    expect((init.body as FormData).get('name')).toBe('a.webp');
  });

  it('throws with the status when the upload fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 401 })));
    await expect(
      ghlDriver().put({ buffer: Buffer.from('x'), filename: 'a.webp', mimetype: 'image/webp' }),
    ).rejects.toThrow(/HTTP 401/);
  });

  it('deletes by file id and treats 404 as removed', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(ghlDriver().remove('f1')).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/medias/f1?altType=location&altId=test-location');
    expect(init.method).toBe('DELETE');
  });
});

describe('storageSettingsService', () => {
  const findOne = (doc: unknown) =>
    vi.spyOn(StorageSetting, 'findOne').mockReturnValue({ lean: async () => doc } as never);

  it('defaults to GoHighLevel when nothing is saved', async () => {
    findOne(null);
    const setting = await storageSettingsService.get();
    expect(setting).toMatchObject({ driver: 'ghl', effectiveDriver: 'ghl', ghlConfigured: true, isDefault: true });
  });

  it('returns the saved choice', async () => {
    findOne({ driver: 'local', updatedAt: new Date() });
    expect(await storageSettingsService.get()).toMatchObject({ driver: 'local', isDefault: false });
  });

  it('deletes through the driver that stored the record', () => {
    expect(storageSettingsService.driverFor('ghl').name).toBe('ghl');
    expect(storageSettingsService.driverFor('local').name).toBe('local');
    expect(storageSettingsService.driverFor(undefined).name).toBe('local');
  });
});
