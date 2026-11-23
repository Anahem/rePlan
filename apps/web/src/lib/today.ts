import {
  currentLogs,
  newId,
  swapResponseSchema,
  todayResponseSchema,
  type DetailLevel,
  type LogCreateBody,
  type LogPayloadInput,
  type SlotLog,
  type SwapResponse,
  type TodayResponse,
  type UserLogStatus,
  logPayloadSchema,
  writeKind,
  EXTRA_SESSION_KEY,
} from '@replan/shared';
import { api, deviceTimeZone } from './api';
import { cachedGet, enqueue, isLogEntry, type OutboxEntry } from './offline';

export const TODAY_KEY = ['today'] as const;

export async function fetchToday(date: string | null): Promise<TodayResponse> {
  const path = date ? `/api/today?date=${date}` : '/api/today';
  return todayResponseSchema.parse(await cachedGet(`today:${date ?? 'current'}`, () => api(path)));
}

export async function fetchSwaps(q: {
  blockId: string;
  date: string;
  sessionKey: string;
  slotKey: string;
  showAll: boolean;
}): Promise<SwapResponse> {
  const params = new URLSearchParams({
    block_id: q.blockId,
    date: q.date,
    session_key: q.sessionKey,
    slot_key: q.slotKey,
    show_all: q.showAll ? '1' : '0',
  });
  return swapResponseSchema.parse(await api(`/api/swaps?${params}`));
}

/** Where a log goes: a planned slot, or an extra session (slotKey null). */
export interface LogTarget {
  blockId: string;
  date: string;
  sessionKey: string;
  slotKey: string | null;
  plannedItemId: string | null;
  extraSessionName?: string | null;
  /** The missed or paused row this log fills, if any (SPEC §5.5). */
  replaces?: SlotLog | null;
  /** The app's today, to show a past-date log as late before it syncs. */
  today?: string;
}

/** A row the day close wrote: there is a slot to log, not a log to edit. */
export const isGap = (log: SlotLog | undefined | null): log is SlotLog =>
  !!log && (log.status === 'missed' || log.status === 'paused');

export interface LogInput {
  status: UserLogStatus;
  actualItemId: string | null;
  detailLevel?: DetailLevel;
  payload: LogPayloadInput;
  /** The log this one replaces (an edit). */
  previous?: SlotLog | null;
}

/** Queues a log (or a new version) in the outbox and returns how it will look. */
export async function saveLog(target: LogTarget, input: LogInput): Promise<SlotLog> {
  const id = newId();
  const loggedAt = new Date().toISOString();
  const payload = logPayloadSchema.parse(input.payload);
  const previous = input.previous ?? target.replaces ?? null;
  const kind = target.today
    ? writeKind(target.date, target.today, previous?.status ?? null)
    : 'new';
  const late =
    input.status !== 'skipped_intentional' &&
    (kind === 'late' || (kind === 'correction' && previous?.status === 'late_logged'));
  const body: LogCreateBody = {
    id,
    block_id: target.blockId,
    date: target.date,
    session_key: target.slotKey ? target.sessionKey : null,
    slot_key: target.slotKey,
    extra_session_name: target.slotKey ? null : (target.extraSessionName ?? null),
    actual_item_id: input.actualItemId,
    status: input.status,
    detail_level: input.detailLevel ?? 'full',
    payload,
    logged_at: loggedAt,
    supersedes_id: previous?.id ?? null,
  };
  const preview: SlotLog = {
    id,
    blockId: target.blockId,
    date: target.date,
    sessionKey: target.slotKey ? target.sessionKey : EXTRA_SESSION_KEY,
    slotKey: target.slotKey,
    extraSessionName: target.slotKey ? null : (target.extraSessionName ?? null),
    plannedItemId: target.plannedItemId,
    actualItemId:
      input.status === 'skipped_intentional'
        ? null
        : (input.actualItemId ?? target.plannedItemId ?? null),
    status: late ? 'late_logged' : input.status,
    detailLevel: input.detailLevel ?? 'full',
    payload,
    loggedAt,
    tz: deviceTimeZone(),
    version: (previous?.version ?? 0) + 1,
    supersedesId: previous?.id ?? null,
    deleted: false,
  };
  await enqueue('/api/logs', body, preview);
  return preview;
}

/** Queues a deleted version of a log. */
export async function deleteLog(log: SlotLog): Promise<void> {
  const id = newId();
  const loggedAt = new Date().toISOString();
  await enqueue(
    `/api/logs/${log.id}/delete`,
    { id, logged_at: loggedAt },
    {
      ...log,
      id,
      loggedAt,
      version: log.version + 1,
      supersedesId: log.id,
      deleted: true,
    },
  );
}

/** Server logs plus writes still in the outbox, reduced to the current log per slot. */
export function mergeLogs(
  serverLogs: SlotLog[],
  outbox: OutboxEntry[],
  blockId: string,
  date: string,
): { logs: SlotLog[]; pending: Set<string> } {
  const local = outbox
    .filter(isLogEntry)
    .map((e) => e.preview)
    .filter((p) => p.blockId === blockId && p.date === date);
  const logs = currentLogs([...serverLogs, ...local]);
  return { logs, pending: new Set(local.map((l) => l.id)) };
}
