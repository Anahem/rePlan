import { describe, expect, it } from 'vitest';
import {
  adherence,
  movingAverage,
  productUsage,
  streaks,
  swapStats,
  weekStart,
  weeksBetween,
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
  payload: { schema_version: 1 },
  ...o,
});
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

describe('metrics', () => {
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
