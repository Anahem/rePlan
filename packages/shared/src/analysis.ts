import { z } from 'zod';
import { BLOCK_KINDS, addDays, type BlockKind } from './block.js';
import { workoutCounts, type LogPayload, type LogStatus } from './logging.js';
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
  detailLevel: 'full' | 'sets_only';
  payload: LogPayload;
  aiEstimate: { rating: 'on_plan' | 'partly' | 'off'; kcal_low: number; kcal_high: number } | null;
}

export interface AItem {
  id: string;
  name: string;
  primaryMuscles: readonly string[];
  perSide: boolean;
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
// Workout: weekly sets, volume, PRs, history

export interface WeekValue {
  week: string;
  key: string;
  value: number;
}

const sumBy = (rows: { week: string; key: string; value: number }[]): WeekValue[] =>
  [...group(rows, (r) => `${r.week}|${r.key}`)]
    .map(([, list]) => ({
      week: list[0]!.week,
      key: list[0]!.key,
      value: list.reduce((s, r) => s + r.value, 0),
    }))
    .sort((a, b) => (a.week === b.week ? a.key.localeCompare(b.key) : a.week < b.week ? -1 : 1));

/** Non-warm-up sets per primary muscle per week; sets-only logs add `set_count`. */
export function weeklySets(logs: readonly ALog[], items: ReadonlyMap<string, AItem>): WeekValue[] {
  const rows: WeekValue[] = [];
  for (const l of logs) {
    const item = l.actualItemId ? items.get(l.actualItemId) : undefined;
    if (!item) continue;
    const { sets } = workoutCounts(l, item.perSide);
    if (!sets) continue;
    const muscles = item.primaryMuscles.length ? item.primaryMuscles : ['other'];
    for (const m of muscles) rows.push({ week: weekStart(l.date), key: m, value: sets });
  }
  return sumBy(rows);
}

/** Σ kg × reps of non-warm-up sets of full-detail logs, per exercise and per muscle. */
export function volume(
  logs: readonly ALog[],
  items: ReadonlyMap<string, AItem>,
): { byExercise: WeekValue[]; byMuscle: WeekValue[] } {
  const ex: WeekValue[] = [];
  const mu: WeekValue[] = [];
  for (const l of logs) {
    const item = l.actualItemId ? items.get(l.actualItemId) : undefined;
    if (!item) continue;
    const { volumeKg } = workoutCounts(l, item.perSide);
    if (!volumeKg) continue;
    const week = weekStart(l.date);
    ex.push({ week, key: item.id, value: volumeKg });
    for (const m of item.primaryMuscles.length ? item.primaryMuscles : ['other']) {
      mu.push({ week, key: m, value: volumeKg });
    }
  }
  return { byExercise: sumBy(ex), byMuscle: sumBy(mu) };
}

/** Epley estimated one-rep max. */
export const epley = (kg: number, reps: number) => kg * (1 + reps / 30);

export interface PrRow {
  itemId: string;
  heaviest: { kg: number; reps: number; date: string };
  e1rm: { value: number; kg: number; reps: number; date: string };
}

/** Heaviest weight and best Epley 1RM per exercise, from full-detail working sets. */
export function prs(logs: readonly ALog[]): PrRow[] {
  const best = new Map<string, PrRow>();
  for (const l of logs) {
    if (!isLogged(l) || l.detailLevel !== 'full' || !l.actualItemId) continue;
    for (const s of l.payload.sets) {
      if (s.set_type !== 'working' || s.weight_kg == null || !s.reps) continue;
      const kg = s.weight_kg;
      const e = Math.round(epley(kg, s.reps) * 10) / 10;
      const cur = best.get(l.actualItemId);
      if (!cur) {
        best.set(l.actualItemId, {
          itemId: l.actualItemId,
          heaviest: { kg, reps: s.reps, date: l.date },
          e1rm: { value: e, kg, reps: s.reps, date: l.date },
        });
        continue;
      }
      if (kg > cur.heaviest.kg || (kg === cur.heaviest.kg && s.reps > cur.heaviest.reps)) {
        cur.heaviest = { kg, reps: s.reps, date: l.date };
      }
      if (e > cur.e1rm.value) cur.e1rm = { value: e, kg, reps: s.reps, date: l.date };
    }
  }
  return [...best.values()];
}

export interface HistoryPoint {
  date: string;
  blockId: string;
  weightKg: number | null;
  reps: number | null;
  sets: number;
}

/** Top set (heaviest, then most reps) per logged session of one exercise, oldest first. */
export function exerciseHistory(logs: readonly ALog[], itemId: string): HistoryPoint[] {
  return logs
    .filter((l) => isLogged(l) && l.actualItemId === itemId)
    .map((l) => {
      const sets = l.payload.sets.filter((s) => s.set_type !== 'warmup');
      const top = [...sets].sort(
        (a, b) => (b.weight_kg ?? 0) - (a.weight_kg ?? 0) || (b.reps ?? 0) - (a.reps ?? 0),
      )[0];
      return {
        date: l.date,
        blockId: l.blockId,
        weightKg: l.detailLevel === 'full' ? (top?.weight_kg ?? null) : null,
        reps: l.detailLevel === 'full' ? (top?.reps ?? null) : null,
        sets: l.detailLevel === 'sets_only' ? (l.payload.set_count ?? 0) : sets.length,
      };
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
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
// Diet

export interface DietStats {
  ratings: { on_plan: number; partly: number; off: number; unrated: number };
  /** Sum of the estimate ranges of each day's meals; days with any estimate. */
  kcal: { date: string; low: number; high: number; meals: number }[];
  staples: { itemId: string; name: string; days: number; of: number }[];
  skipped: number;
}

/**
 * Diet (SPEC §9). A staple counts on a day when its name appears in a meal's
 * text that day (quick-picks add the name); `of` is the days with any meal.
 */
export function dietStats(
  logs: readonly ALog[],
  staples: readonly { id: string; name: string }[],
): DietStats {
  const meals = logs.filter(isLogged);
  const ratings = { on_plan: 0, partly: 0, off: 0, unrated: 0 };
  for (const m of meals) ratings[m.aiEstimate?.rating ?? 'unrated']++;
  const kcal = [
    ...group(
      meals.filter((m) => m.aiEstimate),
      (m) => m.date,
    ),
  ]
    .map(([date, list]) => ({
      date,
      low: list.reduce((s, m) => s + m.aiEstimate!.kcal_low, 0),
      high: list.reduce((s, m) => s + m.aiEstimate!.kcal_high, 0),
      meals: list.length,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const days = group(meals, (m) => m.date);
  const lower = (s: string) => s.toLocaleLowerCase();
  const stapleRows = staples
    .map((s) => ({
      itemId: s.id,
      name: s.name,
      days: [...days.values()].filter((list) =>
        list.some(
          (m) => lower(m.payload.text ?? '').includes(lower(s.name)) || m.actualItemId === s.id,
        ),
      ).length,
      of: days.size,
    }))
    .filter((s) => s.days > 0)
    .sort((a, b) => b.days - a.days);
  return {
    ratings,
    kcal,
    staples: stapleRows,
    skipped: logs.filter((l) => l.status === 'skipped_intentional').length,
  };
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
// Replan

export interface ReplanStatsInput {
  requests: { sentAt: string; costGbp: number | null; status: string }[];
  proposals: {
    kind: BlockKind;
    status: 'pending' | 'accepted' | 'edited' | 'rejected';
    changeIds: string[];
    decision: { accepted?: string[]; edited?: { change_id: string }[]; action?: string } | null;
  }[];
}

/** Requests per week, cost per month, and what happened to the proposed changes per kind. */
export function replanStats({ requests, proposals }: ReplanStatsInput) {
  const perWeek = [...group(requests, (r) => weekStart(r.sentAt.slice(0, 10)))]
    .map(([week, list]) => ({ week, count: list.length }))
    .sort((a, b) => (a.week < b.week ? -1 : 1));
  const costPerMonth = [...group(requests, (r) => r.sentAt.slice(0, 7))]
    .map(([month, list]) => ({
      month,
      gbp: Math.round(list.reduce((s, r) => s + (r.costGbp ?? 0), 0) * 10_000) / 10_000,
    }))
    .sort((a, b) => (a.month < b.month ? -1 : 1));
  const changes = BLOCK_KINDS.map((kind) => {
    const c = { kind, accepted: 0, edited: 0, rejected: 0, pending: 0 };
    for (const p of proposals.filter((x) => x.kind === kind)) {
      if (p.status === 'pending') {
        c.pending += p.changeIds.length;
        continue;
      }
      const accepted = new Set(p.decision?.accepted ?? []);
      const edited = new Set((p.decision?.edited ?? []).map((e) => e.change_id));
      for (const id of p.changeIds) {
        if (edited.has(id) && accepted.has(id)) c.edited++;
        else if (accepted.has(id)) c.accepted++;
        else c.rejected++;
      }
    }
    return c;
  });
  return { perWeek, costPerMonth, changes };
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

const weekValue = z.object({ week: z.string(), key: z.string(), value: z.number() });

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
  weeklySets: z.array(weekValue),
  volume: z.object({ byExercise: z.array(weekValue), byMuscle: z.array(weekValue) }),
  prs: z.array(
    z.object({
      itemId: z.string(),
      heaviest: z.object({ kg: z.number(), reps: z.number(), date: z.string() }),
      e1rm: z.object({ value: z.number(), kg: z.number(), reps: z.number(), date: z.string() }),
    }),
  ),
  exercises: z.array(z.object({ id: z.string(), name: z.string(), sessions: z.number() })),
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
  skincare: z.object({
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
  diet: z.object({
    ratings: z.object({
      on_plan: z.number(),
      partly: z.number(),
      off: z.number(),
      unrated: z.number(),
    }),
    kcal: z.array(
      z.object({ date: z.string(), low: z.number(), high: z.number(), meals: z.number() }),
    ),
    staples: z.array(
      z.object({ itemId: z.string(), name: z.string(), days: z.number(), of: z.number() }),
    ),
    skipped: z.number(),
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
  replan: z.object({
    perWeek: z.array(z.object({ week: z.string(), count: z.number() })),
    costPerMonth: z.array(z.object({ month: z.string(), gbp: z.number() })),
    changes: z.array(
      z.object({
        kind: z.enum(BLOCK_KINDS),
        accepted: z.number(),
        edited: z.number(),
        rejected: z.number(),
        pending: z.number(),
      }),
    ),
  }),
});
export type AnalysisResponse = z.infer<typeof analysisResponseSchema>;

export const exerciseHistoryResponseSchema = z.object({
  item: z.object({ id: z.string(), name: z.string() }),
  points: z.array(
    z.object({
      date: z.string(),
      blockId: z.string(),
      blockName: z.string(),
      weightKg: z.number().nullable(),
      reps: z.number().nullable(),
      sets: z.number(),
    }),
  ),
});
export type ExerciseHistoryResponse = z.infer<typeof exerciseHistoryResponseSchema>;

export const comparisonResponseSchema = z.object({
  blocks: z.array(
    analysisBlockSchema.extend({
      days: z.number(),
      adherence: z.number().nullable(),
      planned: z.number(),
      skipped: z.number(),
      missed: z.number(),
      weeklySets: z.number(),
      volumeKg: z.number(),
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
