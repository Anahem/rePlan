import { newId, type SlotLog } from '@replan/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedGet, enqueue, flush, localDb } from './offline';

const preview = (id: string): SlotLog => ({
  id,
  blockId: 'B',
  date: '2026-11-23',
  sessionKey: 'legs',
  slotKey: 'quads',
  extraSessionName: null,
  plannedItemId: 'I',
  actualItemId: 'I',
  status: 'done',
  detailLevel: 'full',
  payload: { schema_version: 1, sets: [] },
  loggedAt: '2026-11-23T10:00:00.000Z',
  tz: 'Europe/London',
  version: 1,
  supersedesId: null,
  deleted: false,
});

beforeEach(async () => {
  await localDb.outbox.clear();
  await localDb.cache.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('outbox (acceptance test 15)', () => {
  it('keeps writes while offline and sends each once when back online', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', offline);
    const id = newId();
    await enqueue('/api/logs', { id } as never, preview(id));
    await flush();
    expect(await localDb.outbox.count()).toBe(1);

    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        seen.push(JSON.parse(String(init?.body)).id);
        return Response.json({}, { status: 201 });
      }),
    );
    await Promise.all([flush(), flush()]);
    await flush();
    expect(seen).toEqual([id]);
    expect(await localDb.outbox.count()).toBe(0);
  });

  it('marks a refused write and keeps going with the next one', async () => {
    const a = newId();
    const b = newId();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
        JSON.parse(String(init?.body)).id === a
          ? Response.json({ error: 'block_archived' }, { status: 409 })
          : Response.json({}, { status: 201 }),
      ),
    );
    await enqueue('/api/logs', { id: a } as never, preview(a));
    await enqueue('/api/logs', { id: b } as never, preview(b));
    await flush();
    const left = await localDb.outbox.toArray();
    expect(left.map((e) => [e.id, e.error])).toEqual([
      [a, 'The block was archived before this synced.'],
    ]);
  });
});

describe('read cache', () => {
  it('serves the last copy when the network fails, but not over a refusal', async () => {
    expect(await cachedGet('k', async () => ({ v: 1 }))).toEqual({ v: 1 });
    expect(
      await cachedGet('k', async () => {
        throw new TypeError('offline');
      }),
    ).toEqual({ v: 1 });
    await expect(
      cachedGet('missing', async () => {
        throw new TypeError('offline');
      }),
    ).rejects.toThrow('offline');
  });
});
