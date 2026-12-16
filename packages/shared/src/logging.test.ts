import { describe, expect, it } from 'vitest';
import type { BlockDefinition } from './block.js';
import {
  currentLogs,
  logPayloadSchema,
  planDates,
  planForDate,
  rankAlternatives,
  weekdayOf,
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
          {
            key: 'quads',
            label: 'Quads',
            tags: ['quads'],
            item_id: 'ITEM1',
            guidance: null,
            dose: null,
          },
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

describe('log payloads', () => {
  it('keeps notes and drops fields older versions sent', () => {
    expect(payload({ notes: ' Stung a bit ', sets: [], text: 'x' })).toEqual({
      schema_version: 1,
      notes: 'Stung a bit',
    });
    expect(() => payload({ notes: 'x'.repeat(2001) })).toThrow();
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
  payload: payload({}),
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

describe('swap alternatives', () => {
  const item = (id: string, name: string, tags: string[], over = {}) => ({
    id,
    name,
    tags,
    archived: false,
    ...over,
  });
  const items = [
    item('P', 'Gel Cleanser', ['cleanser', 'gentle']),
    item('H', 'Hydrating Cleanser', ['cleanser', 'gentle']),
    item('E', 'Exfoliating Cleanser', ['cleanser']),
    item('B', 'Balm Cleanser', ['cleanser', 'gentle'], { archived: true }),
    item('A', 'Aloe Gel', ['gentle']),
  ];
  const planned = { id: 'P' };

  it('needs all tags, drops archived and the planned item, sorts by use then name', () => {
    const used = new Map([['E', '2026-11-20T10:00:00Z']]);
    expect(rankAlternatives(items, ['cleanser', 'gentle'], planned, used).map((i) => i.id)).toEqual(
      ['H'],
    );
    expect(rankAlternatives(items, ['cleanser'], planned, used).map((i) => i.id)).toEqual([
      'E',
      'H',
    ]);
    expect(rankAlternatives(items, ['cleanser'], planned, new Map()).map((i) => i.id)).toEqual([
      'E',
      'H',
    ]);
  });

  it('Show all relaxes to any tag', () => {
    expect(
      rankAlternatives(items, ['cleanser', 'gentle'], planned, new Map(), true).map((i) => i.id),
    ).toEqual(['A', 'E', 'H']);
  });
});
