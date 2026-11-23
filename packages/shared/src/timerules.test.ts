import { describe, expect, it } from 'vitest';
import { localDate } from './block.js';
import {
  adherenceCounts,
  closedStatus,
  datesToClose,
  isLocked,
  isPaused,
  pausedDays,
  swapPromptCount,
  writeKind,
} from './timerules.js';

describe('local day (acceptance test 4)', () => {
  it('puts 01:30 local time on the previous date with a 03:00 day end', () => {
    expect(localDate(new Date('2026-11-24T01:30:00Z'), 'Europe/London', 3)).toBe('2026-11-23');
    // 01:30 in Kolkata is 20:00 UTC the day before.
    expect(localDate(new Date('2026-11-23T20:00:00Z'), 'Asia/Kolkata', 3)).toBe('2026-11-23');
    expect(localDate(new Date('2026-11-23T22:00:00Z'), 'Asia/Kolkata', 3)).toBe('2026-11-24');
  });
});

describe('pauses and closing days (acceptance test 5)', () => {
  const pauses = [
    { startDate: '2026-11-10', endDate: '2026-11-12' },
    { startDate: '2026-11-20', endDate: null },
  ];
  it('knows paused dates, including open-ended pauses', () => {
    expect(isPaused('2026-11-11', pauses)).toBe(true);
    expect(isPaused('2026-11-13', pauses)).toBe(false);
    expect(isPaused('2026-12-01', pauses)).toBe(true);
    expect(closedStatus('2026-11-13', pauses)).toBe('missed');
    expect(closedStatus('2026-11-12', pauses)).toBe('paused');
    expect(pausedDays({ startDate: '2026-11-10', endDate: '2026-11-12' })).toBe(3);
    expect(pausedDays({ startDate: '2026-11-10', endDate: '2026-11-09' })).toBe(0);
  });

  it('closes days from the start (or after the last close) to yesterday', () => {
    expect(datesToClose('2026-11-20', null, '2026-11-23', null)).toEqual([
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
    ]);
    expect(datesToClose('2026-11-20', null, '2026-11-23', '2026-11-21')).toEqual(['2026-11-22']);
    expect(datesToClose('2026-11-20', '2026-11-20', '2026-11-23', null)).toEqual(['2026-11-20']);
    expect(datesToClose('2026-11-23', null, '2026-11-23', null)).toEqual([]);
  });

  it('leaves paused slots out of adherence', () => {
    expect(
      adherenceCounts([
        { status: 'done' },
        { status: 'late_logged' },
        { status: 'missed' },
        { status: 'skipped_intentional' },
        { status: 'paused' },
      ]),
    ).toEqual({ done: 2, missed: 1, skipped: 1, paused: 1, planned: 4, rate: 0.5 });
  });
});

describe('late logs and the lock', () => {
  it('tells new, late and correction writes apart', () => {
    expect(writeKind('2026-11-23', '2026-11-23', null)).toBe('new');
    expect(writeKind('2026-11-22', '2026-11-23', null)).toBe('late');
    expect(writeKind('2026-11-22', '2026-11-23', 'missed')).toBe('late');
    expect(writeKind('2026-11-22', '2026-11-23', 'done')).toBe('correction');
    expect(isLocked('2026-11-22', '2026-11-22')).toBe(true);
    expect(isLocked('2026-11-23', '2026-11-22')).toBe(false);
    expect(isLocked('2026-11-01', null)).toBe(false);
  });
});

describe('default-change prompt counts (acceptance tests 8 and 9)', () => {
  let n = 0;
  const log = (status: string, actual: string | null, planned = 'P') => {
    n++;
    return {
      status: status as 'done',
      plannedItemId: planned,
      actualItemId: actual,
      date: `2026-11-${String(n).padStart(2, '0')}`,
      loggedAt: `2026-11-${String(n).padStart(2, '0')}T10:00:00Z`,
    };
  };

  it('total: counts every swap to the item', () => {
    n = 0;
    const logs = [
      log('swapped', 'X'),
      log('done', 'P'),
      log('swapped', 'X'),
      log('swapped', 'Y'),
      log('late_logged', 'X'),
    ];
    expect(swapPromptCount(logs, 'X', 'total')).toBe(3);
  });

  it('consecutive: the original resets, missed days do not', () => {
    n = 0;
    const a = [log('swapped', 'X'), log('swapped', 'X'), log('done', 'P'), log('swapped', 'X')];
    expect(swapPromptCount(a, 'X', 'consecutive')).toBe(1);
    n = 0;
    const b = [log('swapped', 'X'), log('missed', null), log('swapped', 'X'), log('swapped', 'X')];
    expect(swapPromptCount(b, 'X', 'consecutive')).toBe(3);
  });
});
