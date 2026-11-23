import { describe, expect, it } from 'vitest';
import {
  adherence,
  dietStats,
  epley,
  exerciseHistory,
  movingAverage,
  productUsage,
  prs,
  replanStats,
  streaks,
  swapStats,
  volume,
  weekStart,
  weeklySets,
  weeksBetween,
  type AItem,
  type ALog,
} from './analysis.js';

let n = 0;
const log = (o: Partial<ALog>): ALog => ({
  id: `L${n++}`,
  blockId: 'B',
  date: '2026-11-23',
  sessionKey: 'legs',
  slotKey: 'quads',
  plannedItemId: 'SQ',
  actualItemId: 'SQ',
  status: 'done',
  detailLevel: 'full',
  payload: { schema_version: 1, sets: [] },
  aiEstimate: null,
  ...o,
});
const set = (set_type: 'warmup' | 'working' | 'drop', weight_kg: number, reps: number) => ({
  set_type,
  weight_kg,
  reps,
  duration_s: null,
  distance_m: null,
});
const items = new Map<string, AItem>([
  ['SQ', { id: 'SQ', name: 'Squat', primaryMuscles: ['quadriceps'], perSide: false }],
  ['LP', { id: 'LP', name: 'Leg Press', primaryMuscles: ['quadriceps', 'glutes'], perSide: false }],
]);

describe('weeks', () => {
  it('starts on Monday', () => {
    expect(weekStart('2026-11-29')).toBe('2026-11-23'); // Sunday
    expect(weekStart('2026-11-23')).toBe('2026-11-23');
    expect(weeksBetween('2026-11-25', '2026-12-08')).toEqual([
      '2026-11-23',
      '2026-11-30',
      '2026-12-07',
    ]);
  });
});

describe('adherence', () => {
  it('leaves paused out of planned and counts skipped and missed apart', () => {
    const rows = adherence([
      log({ status: 'done' }),
      log({ status: 'swapped', actualItemId: 'LP' }),
      log({ status: 'late_logged' }),
      log({ status: 'missed' }),
      log({ status: 'skipped_intentional' }),
      log({ status: 'paused' }),
      log({ slotKey: null, status: 'done' }),
    ]);
    expect(rows).toEqual([
      {
        blockId: 'B',
        week: '2026-11-23',
        planned: 5,
        done: 3,
        skipped: 1,
        missed: 1,
        paused: 1,
        rate: 0.6,
      },
    ]);
  });
});

describe('workout views (acceptance 7)', () => {
  const logs = [
    log({
      payload: {
        schema_version: 1,
        sets: [set('warmup', 60, 10), set('working', 100, 5), set('drop', 80, 8)],
      },
    }),
    log({
      actualItemId: 'LP',
      plannedItemId: 'LP',
      detailLevel: 'sets_only',
      payload: { schema_version: 1, sets: [], set_count: 4 },
    }),
  ];
  it('weekly sets: warm-ups out, sets-only counted, every primary muscle', () => {
    expect(weeklySets(logs, items)).toEqual([
      { week: '2026-11-23', key: 'glutes', value: 4 },
      { week: '2026-11-23', key: 'quadriceps', value: 6 },
    ]);
  });
  it('volume: full-detail only, no warm-ups', () => {
    expect(volume(logs, items).byExercise).toEqual([
      { week: '2026-11-23', key: 'SQ', value: 1140 },
    ]);
  });
  it('PRs from working sets only', () => {
    const r = prs([
      ...logs,
      log({ date: '2026-11-25', payload: { schema_version: 1, sets: [set('working', 90, 10)] } }),
    ]);
    expect(r).toEqual([
      {
        itemId: 'SQ',
        heaviest: { kg: 100, reps: 5, date: '2026-11-23' },
        e1rm: { value: 120, kg: 90, reps: 10, date: '2026-11-25' },
      },
    ]);
    expect(epley(100, 5)).toBeCloseTo(116.67);
  });
  it('history gives the top set per session', () => {
    expect(exerciseHistory(logs, 'SQ')).toEqual([
      { date: '2026-11-23', blockId: 'B', weightKg: 100, reps: 5, sets: 2 },
    ]);
  });
});

describe('swaps and skincare', () => {
  it('counts common swaps and the rate', () => {
    const r = swapStats([
      log({ status: 'swapped', actualItemId: 'LP' }),
      log({ status: 'swapped', actualItemId: 'LP', date: '2026-11-24' }),
      log({}),
      log({ status: 'missed', actualItemId: null }),
    ]);
    expect(r.pairs[0]).toMatchObject({ plannedItemId: 'SQ', actualItemId: 'LP', count: 2 });
    expect(r.rates).toEqual([{ blockId: 'B', swapped: 2, logged: 3, rate: 2 / 3 }]);
  });
  it('streaks skip paused days and break on a miss', () => {
    const s = streaks(
      [
        log({ date: '2026-11-20' }),
        log({ date: '2026-11-21', status: 'missed' }),
        log({ date: '2026-11-22' }),
        log({ date: '2026-11-23', status: 'paused' }),
        log({ date: '2026-11-24' }),
      ],
      new Map(),
    );
    expect(s).toEqual([{ blockId: 'B', sessionKey: 'legs', current: 2, best: 2 }]);
  });
  it('finds products first used as a swap', () => {
    const r = productUsage(
      [log({}), log({ status: 'swapped', actualItemId: 'LP', date: '2026-11-24' })],
      new Set(['SQ']),
    );
    expect(r.usage).toEqual([
      { itemId: 'SQ', count: 1 },
      { itemId: 'LP', count: 1 },
    ]);
    expect(r.newProducts).toEqual([{ itemId: 'LP', firstDate: '2026-11-24' }]);
  });
});

describe('diet, metrics, replan', () => {
  it('rates meals, bands kcal per day, finds staples', () => {
    const d = dietStats(
      [
        log({
          payload: { schema_version: 1, sets: [], text: 'Oats, Protein shake' },
          aiEstimate: { rating: 'on_plan', kcal_low: 300, kcal_high: 400 },
        }),
        log({
          payload: { schema_version: 1, sets: [], text: 'Pizza' },
          aiEstimate: { rating: 'off', kcal_low: 900, kcal_high: 1200 },
        }),
        log({ date: '2026-11-24', payload: { schema_version: 1, sets: [], text: 'salad' } }),
        log({ date: '2026-11-24', status: 'skipped_intentional' }),
      ],
      [{ id: 'PS', name: 'Protein shake' }],
    );
    expect(d.ratings).toEqual({ on_plan: 1, partly: 0, off: 1, unrated: 1 });
    expect(d.kcal).toEqual([{ date: '2026-11-23', low: 1200, high: 1600, meals: 2 }]);
    expect(d.staples).toEqual([{ itemId: 'PS', name: 'Protein shake', days: 1, of: 2 }]);
    expect(d.skipped).toBe(1);
  });
  it('7-day moving average', () => {
    expect(
      movingAverage([
        { date: '2026-11-01', value: 70 },
        { date: '2026-11-05', value: 72 },
        { date: '2026-11-09', value: 74 },
      ]),
    ).toEqual([
      { date: '2026-11-01', value: 70 },
      { date: '2026-11-05', value: 71 },
      { date: '2026-11-09', value: 73 },
    ]);
  });
  it('replan shares per kind', () => {
    const r = replanStats({
      requests: [
        { sentAt: '2026-11-23T10:00:00Z', costGbp: 0.02, status: 'completed' },
        { sentAt: '2026-11-25T10:00:00Z', costGbp: 0.03, status: 'failed' },
      ],
      proposals: [
        {
          kind: 'workout',
          status: 'edited',
          changeIds: ['c1', 'c2', 'c3'],
          decision: { accepted: ['c1', 'c2'], edited: [{ change_id: 'c2' }] },
        },
        { kind: 'diet', status: 'rejected', changeIds: ['c1'], decision: { action: 'reject' } },
      ],
    });
    expect(r.perWeek).toEqual([{ week: '2026-11-23', count: 2 }]);
    expect(r.costPerMonth).toEqual([{ month: '2026-11', gbp: 0.05 }]);
    expect(r.changes.find((c) => c.kind === 'workout')).toMatchObject({
      accepted: 1,
      edited: 1,
      rejected: 1,
    });
    expect(r.changes.find((c) => c.kind === 'diet')).toMatchObject({ rejected: 1 });
  });
});

import { parseCsv, toCsv } from './csv.js';
describe('toCsv', () => {
  it('writes a BOM, quotes what needs it, and parses back', () => {
    const csv = toCsv(
      ['a', 'b', 'c'],
      [
        { a: 'x, "y"', b: 2, c: { k: 1 } },
        { a: null, b: true },
      ],
    );
    expect(csv.startsWith('﻿a,b,c\r\n')).toBe(true);
    expect(parseCsv(csv.slice(1))).toEqual([
      ['a', 'b', 'c'],
      ['x, "y"', '2', '{""k"":1}'.replace(/""/g, '"')],
      ['', 'true', ''],
    ]);
  });
});
