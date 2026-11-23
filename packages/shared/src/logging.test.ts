import { describe, expect, it } from 'vitest';
import type { BlockDefinition } from './block.js';
import {
  EMPTY_PREFILL,
  currentLogs,
  logPayloadSchema,
  payloadIssues,
  planDates,
  planForDate,
  prefillFor,
  rankAlternatives,
  weekdayOf,
  workoutCounts,
  type PrefillCandidate,
  type SlotLog,
} from './logging.js';

const payload = (p: Record<string, unknown>) => logPayloadSchema.parse(p);

describe('day plans', () => {
  const def = {
    schedule: {
      pattern: 'weekly',
      days: {
        mon: [
          {
            key: 'legs',
            name: 'Legs',
            slots: [{ key: 'quads', label: 'Quads', tags: ['quads'], default: 'ITEM1' }],
          },
        ],
        tue: [],
        wed: [],
        thu: [],
        fri: [],
        sat: [],
        sun: [],
      },
    },
  } as unknown as BlockDefinition;

  it('knows the weekday of a date', () => {
    expect(weekdayOf('2026-11-23')).toBe('mon');
    expect(weekdayOf('2026-11-29')).toBe('sun');
  });

  it('builds the plan for a weekday and a rest day', () => {
    expect(planForDate(def, '2026-11-23').sessions).toEqual([
      {
        key: 'legs',
        name: 'Legs',
        slots: [
          { key: 'quads', label: 'Quads', tags: ['quads'], item_id: 'ITEM1', guidance: null },
        ],
      },
    ]);
    expect(planForDate(def, '2026-11-24').sessions).toEqual([]);
  });

  it('lists plan dates from today to the horizon, inside the block', () => {
    expect(planDates('2026-11-01', null, '2026-11-23', 2)).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
    ]);
    expect(planDates('2026-11-25', '2026-11-26', '2026-11-23')).toEqual([
      '2026-11-25',
      '2026-11-26',
    ]);
    expect(planDates('2026-11-01', '2026-11-20', '2026-11-23')).toEqual([]);
  });
});

describe('payload checks', () => {
  it('needs sets with weight and reps for weight × reps exercises', () => {
    expect(payloadIssues('workout', 'done', 'full', payload({ sets: [] }))).toEqual([
      { path: 'payload.sets', message: 'Add at least one set' },
    ]);
    expect(
      payloadIssues(
        'workout',
        'done',
        'full',
        payload({ sets: [{ set_type: 'working', reps: 8 }] }),
      ),
    ).toEqual([{ path: 'payload.sets.0.weight_kg', message: 'Enter the weight' }]);
    expect(
      payloadIssues('workout', 'done', 'full', payload({ sets: [{ duration_s: 60 }] }), 'timed'),
    ).toEqual([]);
  });

  it('needs only a set count in sets-only mode', () => {
    expect(payloadIssues('workout', 'done', 'sets_only', payload({ set_count: 3 }))).toEqual([]);
    expect(payloadIssues('workout', 'done', 'sets_only', payload({}))).toHaveLength(1);
  });

  it('refuses sets outside workouts and on skipped slots', () => {
    expect(payloadIssues('diet', 'done', 'full', payload({ text: 'Rice and dal' }))).toEqual([]);
    expect(
      payloadIssues('skincare', 'done', 'full', payload({ sets: [{ reps: 1, weight_kg: 1 }] })),
    ).toHaveLength(1);
    expect(payloadIssues('workout', 'skipped_intentional', 'full', payload({}))).toEqual([]);
  });

  it('refuses unknown payload fields', () => {
    expect(() => logPayloadSchema.parse({ sets: [], macros: 1 })).toThrow();
  });
});

const log = (over: Partial<SlotLog>): SlotLog => ({
  id: 'A',
  blockId: 'B1',
  date: '2026-11-23',
  sessionKey: 'legs',
  slotKey: 'quads',
  extraSessionName: null,
  plannedItemId: 'I1',
  actualItemId: 'I1',
  status: 'done',
  detailLevel: 'full',
  payload: payload({ sets: [{ weight_kg: 100, reps: 8 }] }),
  loggedAt: '2026-11-23T10:00:00.000Z',
  tz: 'Europe/London',
  version: 1,
  supersedesId: null,
  deleted: false,
  ...over,
});

describe('current logs', () => {
  it('keeps the latest version of a slot', () => {
    const a = log({ id: 'A' });
    const b = log({ id: 'B', supersedesId: 'A', version: 2, loggedAt: '2026-11-23T11:00:00.000Z' });
    expect(currentLogs([a, b]).map((l) => l.id)).toEqual(['B']);
  });

  it('keeps both conflicting versions but the latest logged_at is current', () => {
    const a = log({ id: 'A' });
    const b = log({ id: 'B', supersedesId: 'A', loggedAt: '2026-11-23T12:00:00.000Z' });
    const c = log({ id: 'C', supersedesId: 'A', loggedAt: '2026-11-23T11:00:00.000Z' });
    expect(currentLogs([a, b, c]).map((l) => l.id)).toEqual(['B']);
  });

  it('drops a slot whose current version is deleted; extra entries stay separate', () => {
    const a = log({ id: 'A' });
    const b = log({
      id: 'B',
      supersedesId: 'A',
      deleted: true,
      loggedAt: '2026-11-23T12:00:00.000Z',
    });
    const x = log({ id: 'X', slotKey: null, sessionKey: 'extra', extraSessionName: 'Snack' });
    const y = log({ id: 'Y', slotKey: null, sessionKey: 'extra', extraSessionName: 'Snack' });
    expect(
      currentLogs([a, b, x, y])
        .map((l) => l.id)
        .sort(),
    ).toEqual(['X', 'Y']);
  });
});

describe('prefill (acceptance test 6)', () => {
  const cand = (over: Partial<SlotLog>, blockName = 'Strength', purposeTag = 'strength') =>
    ({ log: log(over), blockName, purposeTag }) as PrefillCandidate;

  it('is blank for an item never logged', () => {
    expect(prefillFor([], 'B1')).toEqual(EMPTY_PREFILL);
  });

  it('marks a log from another block with its name and purpose tag', () => {
    const p = prefillFor([cand({ blockId: 'B0', date: '2026-10-01' }, 'Old block', 'bulk')], 'B1');
    expect(p).toMatchObject({
      source: 'other_block',
      blockName: 'Old block',
      purposeTag: 'bulk',
      date: '2026-10-01',
    });
    expect(p.sets[0]).toMatchObject({ weight_kg: 100, reps: 8 });
  });

  it('takes sets from the latest full log and adds a later sets-only count', () => {
    const p = prefillFor(
      [
        cand({ date: '2026-11-20', loggedAt: '2026-11-20T10:00:00.000Z' }),
        cand({
          date: '2026-11-22',
          loggedAt: '2026-11-22T10:00:00.000Z',
          detailLevel: 'sets_only',
          payload: payload({ set_count: 4 }),
        }),
        cand({
          date: '2026-11-23',
          loggedAt: '2026-11-23T10:00:00.000Z',
          status: 'skipped_intentional',
        }),
      ],
      'B1',
    );
    expect(p).toMatchObject({
      source: 'same_block',
      date: '2026-11-20',
      setsOnly: { date: '2026-11-22', setCount: 4 },
    });
  });
});

describe('workout counts (acceptance test 7)', () => {
  it('counts sets-only in sets but not volume or PRs', () => {
    expect(
      workoutCounts(log({ detailLevel: 'sets_only', payload: payload({ set_count: 3 }) })),
    ).toEqual({ sets: 3, volumeKg: 0, prSets: [] });
  });

  it('leaves warm-ups out of sets, volume and PRs', () => {
    const counts = workoutCounts(
      log({
        payload: payload({
          sets: [
            { set_type: 'warmup', weight_kg: 60, reps: 10 },
            { set_type: 'working', weight_kg: 100, reps: 8 },
            { set_type: 'drop', weight_kg: 80, reps: 6 },
          ],
        }),
      }),
    );
    expect(counts.sets).toBe(2);
    expect(counts.volumeKg).toBe(100 * 8 + 80 * 6);
    expect(counts.prSets.map((s) => s.set_type)).toEqual(['working', 'drop']);
  });

  it('doubles reps for per-side volume', () => {
    expect(workoutCounts(log({}), true).volumeKg).toBe(1600);
  });
});

describe('swap alternatives', () => {
  const item = (id: string, name: string, tags: string[], over = {}) => ({
    id,
    name,
    tags,
    archived: false,
    movementPattern: null as string | null,
    equipment: null as string | null,
    ...over,
  });
  const items = [
    item('P', 'Leg Press', ['quads', 'compound'], { movementPattern: 'squat' }),
    item('H', 'Hack Squat', ['quads', 'compound'], { movementPattern: 'squat' }),
    item('E', 'Leg Extension', ['quads'], { movementPattern: 'isolation' }),
    item('B', 'Belt Squat', ['quads', 'compound'], { movementPattern: 'squat', archived: true }),
    item('A', 'Adductor', ['compound']),
  ];
  const planned = { id: 'P', movementPattern: 'squat' };

  it('needs all tags, drops archived and the planned item, sorts by use then pattern then name', () => {
    const used = new Map([['E', '2026-11-20T10:00:00Z']]);
    expect(rankAlternatives(items, ['quads', 'compound'], planned, used).map((i) => i.id)).toEqual([
      'H',
    ]);
    expect(rankAlternatives(items, ['quads'], planned, used).map((i) => i.id)).toEqual(['E', 'H']);
    expect(rankAlternatives(items, ['quads'], planned, new Map()).map((i) => i.id)).toEqual([
      'H',
      'E',
    ]);
  });

  it('Show all relaxes to any tag', () => {
    expect(
      rankAlternatives(items, ['quads', 'compound'], planned, new Map(), true).map((i) => i.id),
    ).toEqual(['H', 'A', 'E']);
  });
});
