import { describe, expect, it } from 'vitest';
import {
  addDays,
  defaultValues,
  eachSlot,
  endDateFor,
  keyFromName,
  localDate,
  mapDefaults,
  parseDefinitionText,
  validateDefinition,
  type BlockDefinitionInput,
} from './block.js';
import { jaroWinkler, matchName, satisfiesTags } from './matching.js';

/** The SPEC §4 example. */
export const SPEC_EXAMPLE: BlockDefinitionInput = {
  schema_version: 1,
  kind: 'workout',
  name: 'Hypertrophy Jan–Mar',
  purpose_tag: 'hypertrophy',
  duration: { weeks: 10 },
  schedule: {
    pattern: 'weekly',
    days: {
      mon: [
        {
          key: 'legs',
          name: 'Legs',
          slots: [
            { key: 'quads', label: 'Quads', tags: ['quads', 'compound'], default: 'Leg Press' },
            {
              key: 'hams',
              label: 'Hamstrings',
              tags: ['hamstrings'],
              default: 'Romanian Deadlift',
            },
          ],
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
  rules: ['No legs on two consecutive days'],
};

const clone = () => JSON.parse(JSON.stringify(SPEC_EXAMPLE)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('validateDefinition (SPEC §4)', () => {
  it('accepts the spec example', () => {
    const r = validateDefinition(SPEC_EXAMPLE);
    expect(r.ok).toBe(true);
  });

  it('acceptance 1: rejects "weight": 80 anywhere with the field path', () => {
    const def = clone();
    def.schedule.days.mon[0].slots[1].weight = 80;
    const r = validateDefinition(def);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.issues).toHaveLength(1);
      expect(r.issues[0]!.path).toBe('schedule.days.mon.0.slots.1.weight');
      expect(r.issues[0]!.message).toMatch(/never hold dosage/);
    }
    const top = { ...clone(), reps: 10 };
    const r2 = validateDefinition(top);
    expect(!r2.ok && r2.issues[0]!.path).toBe('reps');
  });

  it('rejects unknown fields with a clear error', () => {
    const def = clone();
    def.schedule.days.mon[0].colour = 'red';
    const r = validateDefinition(def);
    expect(!r.ok && r.issues).toEqual([
      { path: 'schedule.days.mon.0', message: 'Unknown field: colour' },
    ]);
  });

  it('needs a default or guidance per slot, unique keys and at least one session', () => {
    const def = clone();
    delete def.schedule.days.mon[0].slots[0].default;
    def.schedule.days.mon[0].slots[1].key = 'quads';
    const r = validateDefinition(def);
    expect(!r.ok && r.issues.map((i) => i.path).sort()).toEqual([
      'schedule.days.mon.0.slots.0.default',
      'schedule.days.mon.0.slots.1.key',
    ]);

    const empty = clone();
    empty.schedule.days.mon = [];
    expect(!validateDefinition(empty).ok).toBe(true);
  });

  it('accepts daily schedules, guidance-only slots and every duration form', () => {
    const daily = {
      ...clone(),
      kind: 'diet',
      duration: { open_ended: true },
      schedule: {
        pattern: 'daily',
        sessions: [
          {
            key: 'lunch',
            name: 'Lunch',
            slots: [
              { key: 'main', label: 'Main', tags: [], guidance: 'Simple carbs + some protein' },
            ],
          },
        ],
      },
    };
    expect(validateDefinition(daily).ok).toBe(true);
    expect(validateDefinition({ ...daily, duration: { end_date: '2027-03-31' } }).ok).toBe(true);
    expect(validateDefinition({ ...daily, duration: { weeks: 0 } }).ok).toBe(false);
  });

  it('normalises tags', () => {
    const def = clone();
    def.schedule.days.mon[0].slots[0].tags = ['Quads', 'Single Leg'];
    const r = validateDefinition(def);
    expect(r.ok && eachSlot(r.definition)[0]!.slot.tags).toEqual(['quads', 'single-leg']);
  });

  it('reports JSON syntax errors', () => {
    const r = parseDefinitionText('{ "kind": ');
    expect(!r.ok && r.issues[0]!.message).toMatch(/Not valid JSON/);
  });
});

describe('slot helpers', () => {
  it('walks slots in order with paths and maps defaults', () => {
    const r = validateDefinition(SPEC_EXAMPLE);
    if (!r.ok) throw new Error('invalid');
    expect(eachSlot(r.definition).map((s) => s.path)).toEqual([
      'schedule.days.mon.0.slots.0',
      'schedule.days.mon.0.slots.1',
    ]);
    expect(defaultValues(r.definition)).toEqual(['Leg Press', 'Romanian Deadlift']);
    const mapped = mapDefaults(r.definition, (v) => (v === 'Leg Press' ? 'ID1' : null));
    expect(eachSlot(mapped).map((s) => s.slot.default)).toEqual(['ID1', undefined]);
    expect(defaultValues(r.definition)).toEqual(['Leg Press', 'Romanian Deadlift']); // unchanged
  });

  it('makes keys from names', () => {
    expect(keyFromName('Upper A')).toBe('upper-a');
    expect(keyFromName('Upper A', ['upper-a'])).toBe('upper-a-2');
    expect(keyFromName('!!!')).toBe('item');
  });
});

describe('dates', () => {
  it('computes end dates from durations', () => {
    expect(endDateFor({ weeks: 10 }, '2026-12-07')).toBe('2027-02-14');
    expect(endDateFor({ end_date: '2027-01-31' }, '2026-12-07')).toBe('2027-01-31');
    expect(endDateFor({ open_ended: true }, '2026-12-07')).toBeNull();
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('acceptance 4 basis: 01:30 local with day end 3 is the previous date', () => {
    // 01:30 in London on 24 Nov = 01:30Z
    expect(localDate(new Date('2026-11-24T01:30:00Z'), 'Europe/London', 3)).toBe('2026-11-23');
    expect(localDate(new Date('2026-11-24T03:30:00Z'), 'Europe/London', 3)).toBe('2026-11-24');
    // 01:30 IST on 24 Nov = 20:00Z on 23 Nov
    expect(localDate(new Date('2026-11-23T20:00:00Z'), 'Asia/Kolkata', 3)).toBe('2026-11-23');
  });
});

describe('name matching (SPEC §4)', () => {
  const items = [
    { id: '1', name: 'Bulgarian Split Squat', aliases: [] },
    { id: '2', name: 'Barbell Squat', aliases: ['Back Squat'] },
    { id: '3', name: 'Split Squat', aliases: [] },
    { id: '4', name: 'Leg Press', aliases: [] },
  ];

  it('matches names and aliases after normalising', () => {
    expect(matchName('  back   SQUAT ', items)).toMatchObject({ kind: 'match', item: { id: '2' } });
    expect(matchName('leg-press', items)).toMatchObject({ kind: 'match', item: { id: '4' } });
  });

  it('acceptance 2: "  bulgarian   split SQAUT " suggests Bulgarian Split Squat first', () => {
    const r = matchName('  bulgarian   split SQAUT ', items);
    expect(r.kind).toBe('unmatched');
    if (r.kind === 'unmatched') {
      expect(r.suggestions[0]!.item.name).toBe('Bulgarian Split Squat');
      expect(r.suggestions.length).toBeLessThanOrEqual(3);
      for (const s of r.suggestions) expect(s.score).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('suggests nothing below 0.8', () => {
    expect(matchName('Cable Crunch', items)).toEqual({ kind: 'unmatched', suggestions: [] });
  });

  it('computes Jaro-Winkler like the reference values', () => {
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.961, 3);
    expect(jaroWinkler('dixon', 'dicksonx')).toBeCloseTo(0.813, 3);
    expect(jaroWinkler('', 'a')).toBe(0);
  });

  it('checks slot tags', () => {
    expect(satisfiesTags(['quads', 'compound', 'barbell'], ['quads', 'compound'])).toBe(true);
    expect(satisfiesTags(['quads'], ['quads', 'compound'])).toBe(false);
    expect(satisfiesTags([], [])).toBe(true);
  });
});

describe('library CSV', async () => {
  const { parseCsv, libraryCsvRowSchema } = await import('./csv.js');
  it('parses quotes, escaped quotes, CRLF and a BOM', () => {
    expect(parseCsv('﻿name,tags\r\n"Squat, Back","a;""b"""\r\n\r\nPlank,\n')).toEqual([
      ['name', 'tags'],
      ['Squat, Back', 'a;"b"'],
      ['Plank', ''],
    ]);
  });

  it('reads rows with ; lists and flexible booleans', () => {
    const r = libraryCsvRowSchema.parse({
      name: 'Lunge',
      kind: 'Exercise',
      tags: 'quads; single-leg',
      aliases: '',
      log_type: '',
      per_side: 'yes',
      equipment: '',
      primary_muscles: 'quadriceps',
    });
    expect(r).toMatchObject({
      kind: 'exercise',
      tags: ['quads', 'single-leg'],
      per_side: true,
      aliases: [],
    });
    expect(libraryCsvRowSchema.safeParse({ name: 'x', kind: 'food' }).success).toBe(false);
  });
});
