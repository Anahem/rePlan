import { newId } from '@replan/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffMs, processUploads } from './journal';
import { localDb } from './offline';

const upload = (postId: string) => ({
  id: newId(),
  postId,
  blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
  createdAt: new Date().toISOString(),
  attempts: 0,
  nextAt: 0,
  error: null,
});

beforeEach(async () => {
  await localDb.outbox.clear();
  await localDb.uploads.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('photo upload queue (SPEC §8 step 3)', () => {
  it('backs off exponentially up to 30 minutes', () => {
    expect(backoffMs(0)).toBe(5_000);
    expect(backoffMs(3)).toBe(40_000);
    expect(backoffMs(20)).toBe(30 * 60_000);
  });

  it('waits for the post to sync, retries server errors later, and removes uploaded photos', async () => {
    const postId = newId();
    const u = upload(postId);
    await localDb.uploads.put(u);
    await localDb.outbox.put({
      id: postId,
      kind: 'post',
      path: '/api/posts',
      body: { id: postId, block_id: 'b', date: '2026-11-23' },
      preview: {} as never,
      createdAt: new Date().toISOString(),
      attempts: 0,
      error: null,
    });
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response('{}', { status: 500 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await processUploads();
    expect(fetchMock).not.toHaveBeenCalled();

    await localDb.outbox.clear();
    await processUploads();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const after = await localDb.uploads.get(u.id);
    expect(after?.attempts).toBe(1);
    expect(after!.nextAt).toBeGreaterThan(Date.now());

    // Not due yet: nothing is sent.
    await processUploads();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
    await processUploads(after!.nextAt + 1);
    expect(await localDb.uploads.count()).toBe(0);
    expect(fetchMock.mock.calls[1]![0]).toBe(`/api/photos/${u.id}`);
  });

  it('stops retrying a photo the server refuses', async () => {
    const u = upload(newId());
    await localDb.uploads.put(u);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 400 })),
    );
    await processUploads();
    expect((await localDb.uploads.get(u.id))?.error).toBe('Refused (400)');
  });
});
