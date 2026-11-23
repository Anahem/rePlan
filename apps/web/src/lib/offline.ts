import type {
  LogCreateBody,
  LogDeleteBody,
  MetricEntry,
  MetricEntryBody,
  Post,
  PostCreateBody,
  SlotLog,
} from '@replan/shared';
import Dexie, { type Table } from 'dexie';
import { useSyncExternalStore } from 'react';
import { api, ApiError } from './api';

/**
 * Offline store (SPEC §2, §5.11). Every write goes to the outbox first with its
 * client ULID and is sent when online; the server treats the ID as an idempotency
 * key, so a write that is sent twice is saved once. Reads are cached by key so
 * Today opens without a connection.
 */
interface OutboxBase {
  /** The ULID of the version being written. */
  id: string;
  path: string;
  createdAt: string;
  attempts: number;
  /** Set when the server refused it; it then waits for the user. */
  error: string | null;
}

/** A queued write and, for showing it before it syncs, what it will look like once saved. */
export type OutboxEntry = OutboxBase &
  (
    | { kind?: 'log'; body: LogCreateBody | LogDeleteBody; preview: SlotLog }
    | { kind: 'post'; body: PostCreateBody; preview: Post }
    | {
        kind: 'metric';
        body: MetricEntryBody | { id: string; logged_at: string };
        preview: MetricEntry;
      }
  );
export type OutboxKind = NonNullable<OutboxEntry['kind']>;

/** Log writes (entries queued before M6 have no kind). */
export const isLogEntry = (e: OutboxEntry): e is Extract<OutboxEntry, { preview: SlotLog }> =>
  !e.kind || e.kind === 'log';

/** A short line naming a refused write. */
export function entryLabel(e: OutboxEntry): string {
  if (e.kind === 'post') return `journal post, ${e.preview.date}`;
  if (e.kind === 'metric') return 'metric entry';
  return e.preview.date;
}

/** A photo file waiting to upload (SPEC §8 step 3). */
export interface UploadEntry {
  /** The photo's ULID. */
  id: string;
  postId: string;
  blob: Blob;
  createdAt: string;
  attempts: number;
  /** Epoch ms of the next try. */
  nextAt: number;
  error: string | null;
}

interface CacheEntry {
  key: string;
  value: unknown;
  savedAt: string;
}

class ReplanDb extends Dexie {
  outbox!: Table<OutboxEntry, string>;
  cache!: Table<CacheEntry, string>;
  uploads!: Table<UploadEntry, string>;
  constructor() {
    super('replan');
    this.version(1).stores({ outbox: 'id, createdAt', cache: 'key' });
    this.version(2).stores({
      outbox: 'id, createdAt',
      cache: 'key',
      uploads: 'id, postId, createdAt',
    });
  }
}

export const localDb = new ReplanDb();

// ---- change notifications --------------------------------------------------

let snapshot: OutboxEntry[] = [];
const listeners = new Set<() => void>();
const syncedListeners = new Set<() => void>();

async function refresh(): Promise<void> {
  try {
    snapshot = await localDb.outbox.orderBy('createdAt').toArray();
  } catch {
    snapshot = [];
  }
  listeners.forEach((l) => l());
}

/** Pending writes, oldest first. Re-renders when the outbox changes. */
export function useOutbox(): OutboxEntry[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
    () => snapshot,
  );
}

/** Called after writes reach the server, e.g. to refetch Today. */
export function onSynced(fn: () => void): () => void {
  syncedListeners.add(fn);
  return () => syncedListeners.delete(fn);
}

// ---- outbox ----------------------------------------------------------------

type Payload<K extends OutboxKind> = Extract<OutboxEntry, { kind?: K }>;

export async function enqueue<K extends OutboxKind = 'log'>(
  path: string,
  body: Payload<K>['body'],
  preview: Payload<K>['preview'],
  kind?: K,
) {
  await localDb.outbox.put({
    id: body.id,
    path,
    body,
    preview,
    kind: kind ?? 'log',
    createdAt: new Date().toISOString(),
    attempts: 0,
    error: null,
  } as OutboxEntry);
  await refresh();
  void flush();
}

/** Drops a write the server refused. */
export async function discard(id: string) {
  await localDb.outbox.delete(id);
  await refresh();
}

const REFUSAL_TEXT: Record<string, string> = {
  block_archived: 'The block was archived before this synced.',
  outside_block: 'The date is outside the block.',
  unknown_slot: 'The slot is no longer in the plan.',
  future_date: 'The date is in the future.',
  archived: 'The metric was archived before this synced.',
};

let flushing: Promise<void> | null = null;
let again = false;

/** Sends pending writes in order. Stops at the first network failure. */
export function flush(): Promise<void> {
  if (flushing) {
    // A write queued during a run is sent by a second run right after it.
    again = true;
    return flushing;
  }
  flushing = (async () => {
    let sent = 0;
    try {
      const entries = await localDb.outbox.orderBy('createdAt').toArray();
      for (const entry of entries) {
        if (entry.error) continue;
        try {
          await api(entry.path, { body: entry.body });
          await localDb.outbox.delete(entry.id);
          sent++;
        } catch (err) {
          if (
            err instanceof ApiError &&
            err.status >= 400 &&
            err.status < 500 &&
            err.status !== 401 &&
            err.status !== 408 &&
            err.status !== 429
          ) {
            const first = err.issues[0];
            await localDb.outbox.update(entry.id, {
              attempts: entry.attempts + 1,
              error: REFUSAL_TEXT[err.code] ?? first?.message ?? `Refused (${err.code})`,
            });
            continue;
          }
          await localDb.outbox.update(entry.id, { attempts: entry.attempts + 1 });
          break; // offline or server down: try again later, in order
        }
      }
    } finally {
      flushing = null;
      await refresh();
      if (sent) syncedListeners.forEach((l) => l());
      if (again) {
        again = false;
        void flush();
      }
    }
  })();
  return flushing;
}

/** Starts syncing: now, whenever the device comes online, and every 30 seconds. */
export function startSync(): () => void {
  void refresh().then(() => flush());
  const onOnline = () => void flush();
  window.addEventListener('online', onOnline);
  const timer = window.setInterval(() => {
    if (navigator.onLine && snapshot.some((e) => !e.error)) void flush();
  }, 30_000);
  return () => {
    window.removeEventListener('online', onOnline);
    window.clearInterval(timer);
  };
}

// ---- read cache ------------------------------------------------------------

/**
 * Fetches from the API and caches the result; without a connection, returns the
 * cached copy. Refusals from the server (4xx) are not hidden by the cache.
 */
export async function cachedGet<T>(key: string, load: () => Promise<T>): Promise<T> {
  try {
    const value = await load();
    try {
      await localDb.cache.put({ key, value, savedAt: new Date().toISOString() });
    } catch {
      // storage full or unavailable: the app still works online
    }
    return value;
  } catch (err) {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) throw err;
    const hit = await localDb.cache.get(key).catch(() => undefined);
    if (hit) return hit.value as T;
    throw err;
  }
}
