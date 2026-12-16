import { z } from 'zod';
import { BLOCK_KINDS, addDays } from './block.js';
import type { LogPayload, LogStatus } from './logging.js';
import { adherenceCounts, isPaused, type PauseRange } from './timerules.js';

// Analysis (SPEC §9): pure functions over the current log versions.

/** The Monday of a date's week (ISO weeks). */
export function weekStart(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((day + 6) % 7));
}

/** Every Monday from the week of `from` to the week of `to`. */
export function weeksBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let w = weekStart(from); w <= to; w = addDays(w, 7)) out.push(w);
  return out;
}

export interface ALog {
  id: string;
  blockId: string;
  date: string;
  sessionKey: string;
  slotKey: string | null;
  plannedItemId: string | null;
  actualItemId: string | null;
  status: LogStatus;
  payload: LogPayload;
}

const LOGGED: readonly LogStatus[] = ['done', 'swapped', 'late_logged'];
const isLogged = (l: Pick<ALog, 'status'>) => LOGGED.includes(l.status);

function group<T, K extends string>(rows: readonly T[], key: (r: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
}

// ---------------------------------------------------------------------------
// Adherence

export interface AdherenceRow {
  blockId: string;
  week: string;
  planned: number;
  done: number;
  skipped: number;
  missed: number;
  paused: number;
  /** done / planned, or null when nothing was planned. */
  rate: number | null;
}

/**
 * Per block and week (SPEC §9): planned slots against done + swapped + late.
 * Paused slots leave the denominator; skipped and missed are their own counts.
 * Extra sessions aren't planned, so they don't count.
 */
export function adherence(logs: readonly ALog[]): AdherenceRow[] {
  const planned = logs.filter((l) => l.slotKey !== null);
  return [...group(planned, (l) => `${l.blockId}|${weekStart(l.date)}`)]
    .map(([k, rows]) => {
      const [blockId, week] = k.split('|') as [string, string];
      const c = adherenceCounts(rows);
      return {
        blockId,
        week,
        planned: c.planned,
        done: c.done,
        skipped: c.skipped,
        missed: c.missed,
        paused: c.paused,
        rate: c.rate,
      };
    })
    .sort((a, b) =>
      a.week === b.week ? a.blockId.localeCompare(b.blockId) : a.week < b.week ? -1 : 1,
    );
}

// ---------------------------------------------------------------------------
// Swaps

export interface SwapPair {
  blockId: string;
  sessionKey: string;
  slotKey: string;
  plannedItemId: string;
  actualItemId: string;
  count: number;
}

/** Most common swaps per slot, and the swap rate per block (swapped / logged). */
export function swapStats(logs: readonly ALog[]): {
  pairs: SwapPair[];
  rates: { blockId: string; swapped: number; logged: number; rate: number | null }[];
} {
  const swaps = logs.filter(
    (l) =>
      l.status !== 'skipped_intentional' &&
      l.slotKey &&
      l.plannedItemId &&
      l.actualItemId &&
      l.actualItemId !== l.plannedItemId &&
      isLogged(l),
  );
  const pairs = [
    ...group(
      swaps,
      (l) => `${l.blockId}|${l.sessionKey}|${l.slotKey}|${l.plannedItemId}|${l.actualItemId}`,
    ),
  ]
    .map(([, list]) => ({
      blockId: list[0]!.blockId,
      sessionKey: list[0]!.sessionKey,
      slotKey: list[0]!.slotKey!,
      plannedItemId: list[0]!.plannedItemId!,
      actualItemId: list[0]!.actualItemId!,
      count: list.length,
    }))
    .sort((a, b) => b.count - a.count);
  const rates = [
    ...group(
      logs.filter((l) => l.slotKey && isLogged(l)),
      (l) => l.blockId,
    ),
  ].map(([blockId, list]) => {
    const swapped = list.filter((l) => swaps.includes(l)).length;
    return {
      blockId,
      swapped,
      logged: list.length,
      rate: list.length ? swapped / list.length : null,
    };
  });
  return { pairs, rates };
}

// ---------------------------------------------------------------------------
// Skincare

export interface StreakRow {
  blockId: string;
  sessionKey: string;
  current: number;
  best: number;
}

/**
 * Streaks per session: consecutive days on which every slot of the session was
 * done, swapped or logged late. Paused days neither count nor break a streak; a
 * day without any row (such as today before logging) is skipped too.
 */
export function streaks(
  logs: readonly ALog[],
  pauses: ReadonlyMap<string, readonly PauseRange[]>,
): StreakRow[] {
  const out: StreakRow[] = [];
  const planned = logs.filter((l) => l.slotKey !== null);
  for (const [k, rows] of group(planned, (l) => `${l.blockId}|${l.sessionKey}`)) {
    const [blockId, sessionKey] = k.split('|') as [string, string];
    const byDate = group(rows, (l) => l.date);
    const dates = [...byDate.keys()].sort();
    let run = 0;
    let best = 0;
    for (const d of dates) {
      const day = byDate.get(d)!;
      if (isPaused(d, pauses.get(blockId) ?? []) || day.every((l) => l.status === 'paused'))
        continue;
      if (day.every(isLogged)) {
        run++;
        best = Math.max(best, run);
      } else run = 0;
    }
    out.push({ blockId, sessionKey, current: run, best });
  }
  return out;
}

/** How often each item was used, and swapped-in items never used before the range. */
export function productUsage(
  logs: readonly ALog[],
  usedBefore: ReadonlySet<string>,
): {
  usage: { itemId: string; count: number }[];
  newProducts: { itemId: string; firstDate: string }[];
} {
  const used = logs.filter((l) => isLogged(l) && l.actualItemId);
  const usage = [...group(used, (l) => l.actualItemId!)]
    .map(([itemId, list]) => ({ itemId, count: list.length }))
    .sort((a, b) => b.count - a.count);
  const firsts = new Map<string, string>();
  for (const l of [...used].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (!firsts.has(l.actualItemId!)) firsts.set(l.actualItemId!, l.date);
  }
  const newProducts = [...firsts]
    .filter(([id]) => !usedBefore.has(id))
    .filter(([id, d]) =>
      used.some(
        (l) => l.actualItemId === id && l.date === d && l.plannedItemId && l.plannedItemId !== id,
      ),
    )
    .map(([itemId, firstDate]) => ({ itemId, firstDate }));
  return { usage, newProducts };
}

// ---------------------------------------------------------------------------
// Metrics

/** Trailing moving average over `days` calendar days (the point's day included). */
export function movingAverage(
  points: readonly { date: string; value: number }[],
  days = 7,
): { date: string; value: number }[] {
  const sorted = [...points].sort((a, b) => (a.date < b.date ? -1 : 1));
  return sorted.map((p) => {
    const from = addDays(p.date, -(days - 1));
    const win = sorted.filter((q) => q.date >= from && q.date <= p.date);
    return {
      date: p.date,
      value: Math.round((win.reduce((s, q) => s + q.value, 0) / win.length) * 100) / 100,
    };
  });
}

// ---------------------------------------------------------------------------
// API shapes

export const analysisQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  block_id: z.string().min(1).optional(),
  purpose_tag: z.string().min(1).optional(),
});
export type AnalysisQuery = z.infer<typeof analysisQuerySchema>;

export const analysisBlockSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(BLOCK_KINDS),
  purposeTag: z.string().nullable(),
  status: z.string(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
});

export const analysisResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  weeks: z.array(z.string()),
  blocks: z.array(analysisBlockSchema),
  /** Every block, for the filter (the list above is the filtered one). */
  allBlocks: z.array(analysisBlockSchema),
  purposeTags: z.array(z.string()),
  items: z.record(z.string(), z.object({ name: z.string(), kind: z.string() })),
  pauses: z.array(z.object({ blockId: z.string(), start: z.string(), end: z.string() })),
  adherence: z.array(
    z.object({
      blockId: z.string(),
      week: z.string(),
      planned: z.number(),
      done: z.number(),
      skipped: z.number(),
      missed: z.number(),
      paused: z.number(),
      rate: z.number().nullable(),
    }),
  ),
  swaps: z.object({
    pairs: z.array(
      z.object({
        blockId: z.string(),
        sessionKey: z.string(),
        slotKey: z.string(),
        slotLabel: z.string(),
        plannedItemId: z.string(),
        actualItemId: z.string(),
        count: z.number(),
      }),
    ),
    rates: z.array(
      z.object({
        blockId: z.string(),
        swapped: z.number(),
        logged: z.number(),
        rate: z.number().nullable(),
      }),
    ),
    prompts: z.object({
      yes: z.number(),
      not_now: z.number(),
      never: z.number(),
      open: z.number(),
    }),
  }),
  /** Streaks and item use over every kind (was skincare only). */
  routines: z.object({
    streaks: z.array(
      z.object({
        blockId: z.string(),
        sessionKey: z.string(),
        sessionName: z.string(),
        current: z.number(),
        best: z.number(),
      }),
    ),
    usage: z.array(z.object({ itemId: z.string(), count: z.number() })),
    newProducts: z.array(z.object({ itemId: z.string(), firstDate: z.string() })),
  }),
  metrics: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      unit: z.string().nullable(),
      valueKind: z.enum(['number', 'scale', 'text']),
      scaleMin: z.number().nullable(),
      scaleMax: z.number().nullable(),
      points: z.array(z.object({ date: z.string(), value: z.number() })),
      average: z.array(z.object({ date: z.string(), value: z.number() })),
    }),
  ),
});
export type AnalysisResponse = z.infer<typeof analysisResponseSchema>;

export const comparisonResponseSchema = z.object({
  blocks: z.array(
    analysisBlockSchema.extend({
      days: z.number(),
      adherence: z.number().nullable(),
      planned: z.number(),
      skipped: z.number(),
      missed: z.number(),
      swaps: z.number(),
      swapRate: z.number().nullable(),
      metrics: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          unit: z.string().nullable(),
          first: z.number().nullable(),
          last: z.number().nullable(),
          change: z.number().nullable(),
        }),
      ),
    }),
  ),
});
export type ComparisonResponse = z.infer<typeof comparisonResponseSchema>;
