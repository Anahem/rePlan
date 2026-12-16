import { describe, expect, it } from 'vitest';
import {
  ITEM_KIND_FOR_BLOCK,
  doseFor,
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
  kind: 'skincare',
  name: 'Barrier repair Jan–Mar',
  purpose_tag: 'barrier repair',
  duration: { weeks: 10 },
  schedule: {
    pattern: 'weekly',
    days: {
      mon: [
        {
          key: 'pm',
          name: 'PM',
          slots: [
            {
              key: 'cleanse',
              label: 'Cleanse',
              tags: ['cleanser', 'gentle'],
              default: 'Gel Cleanser',
            },
            {
              key: 'active',
              label: 'Active',
              tags: ['retinoid'],
              default: 'Retinal 0.1%',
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
  rules: ['No retinoid and exfoliant the same night'],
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
    def.schedule.days.mon[0].slots[1].key = 'cleanse';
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
      duration: { open_ended: true },
      schedule: {
        pattern: 'daily',
        sessions: [
          {
            key: 'am',
            name: 'AM',
            slots: [{ key: 'spf', label: 'SPF', tags: [], guidance: 'Two finger lengths' }],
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
    def.schedule.days.mon[0].slots[0].tags = ['Cleanser', 'Low pH'];
    const r = validateDefinition(def);
    expect(r.ok && eachSlot(r.definition)[0]!.slot.tags).toEqual(['cleanser', 'low-ph']);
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
    expect(defaultValues(r.definition)).toEqual(['Gel Cleanser', 'Retinal 0.1%']);
    const mapped = mapDefaults(r.definition, (v) => (v === 'Gel Cleanser' ? 'ID1' : null));
    expect(eachSlot(mapped).map((s) => s.slot.default)).toEqual(['ID1', undefined]);
    expect(defaultValues(r.definition)).toEqual(['Gel Cleanser', 'Retinal 0.1%']); // unchanged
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
    { id: '1', name: 'CeraVe Hydrating Cleanser', aliases: [] },
    { id: '2', name: 'Retinal 0.1%', aliases: ['Retinal'] },
    { id: '3', name: 'Hydrating Cleanser', aliases: [] },
    { id: '4', name: 'Gel-Cream', aliases: [] },
  ];

  it('matches names and aliases after normalising', () => {
    expect(matchName('  RETINAL ', items)).toMatchObject({ kind: 'match', item: { id: '2' } });
    expect(matchName('gel cream', items)).toMatchObject({ kind: 'match', item: { id: '4' } });
  });

  it('acceptance 2: "  cerave   hydrating CLEANSRE " suggests CeraVe Hydrating Cleanser first', () => {
    const r = matchName('  cerave   hydrating CLEANSRE ', items);
    expect(r.kind).toBe('unmatched');
    if (r.kind === 'unmatched') {
      expect(r.suggestions[0]!.item.name).toBe('CeraVe Hydrating Cleanser');
      expect(r.suggestions.length).toBeLessThanOrEqual(3);
      for (const s of r.suggestions) expect(s.score).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('suggests nothing below 0.8', () => {
    expect(matchName('Mineral Sunscreen', items)).toEqual({ kind: 'unmatched', suggestions: [] });
  });

  it('computes Jaro-Winkler like the reference values', () => {
    expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.961, 3);
    expect(jaroWinkler('dixon', 'dicksonx')).toBeCloseTo(0.813, 3);
    expect(jaroWinkler('', 'a')).toBe(0);
  });

  it('checks slot tags', () => {
    expect(satisfiesTags(['serum', 'niacinamide', 'am'], ['serum', 'niacinamide'])).toBe(true);
    expect(satisfiesTags(['serum'], ['serum', 'niacinamide'])).toBe(false);
    expect(satisfiesTags([], [])).toBe(true);
  });
});

describe('library CSV', async () => {
  const { parseCsv, libraryCsvRowSchema } = await import('./csv.js');
  it('parses quotes, escaped quotes, CRLF and a BOM', () => {
    expect(parseCsv('﻿name,tags\r\n"Cleanser, gentle","a;""b"""\r\n\r\nToner,\n')).toEqual([
      ['name', 'tags'],
      ['Cleanser, gentle', 'a;"b"'],
      ['Toner', ''],
    ]);
  });

  it('reads rows with ; lists and optional brand and notes', () => {
    const r = libraryCsvRowSchema.parse({
      name: 'Niacinamide 10%',
      kind: 'Product',
      tags: 'serum; niacinamide',
      aliases: '',
      brand: 'The Ordinary',
      notes: '',
    });
    expect(r).toMatchObject({
      kind: 'product',
      tags: ['serum', 'niacinamide'],
      brand: 'The Ordinary',
      aliases: [],
    });
    expect(r.notes).toBeUndefined();
    expect(libraryCsvRowSchema.safeParse({ name: 'x', kind: 'food' }).success).toBe(false);
  });
});

describe('supplements, cycle and doses (DECISIONS.md #98)', () => {
  const cycle = (slot: Record<string, unknown>) => ({
    schema_version: 1,
    kind: 'cycle',
    name: 'Cycle 1',
    duration: { weeks: 12 },
    schedule: {
      pattern: 'daily',
      sessions: [{ key: 'am', name: 'AM', slots: [{ key: 'a', label: 'A', tags: [], ...slot }] }],
    },
  });

  it('accepts a plain-text dose and dose changes in week order', () => {
    const ok = validateDefinition(
      cycle({
        default: 'Compound A',
        dose: '250 mg',
        dose_steps: [
          { from_week: 5, dose: '500 mg' },
          { from_week: 9, dose: '250 mg' },
        ],
      }),
    );
    expect(ok.ok).toBe(true);
    expect(ITEM_KIND_FOR_BLOCK.cycle).toBe('supplement');
    expect(ITEM_KIND_FOR_BLOCK.supplements).toBe('supplement');
  });

  it('refuses steps without a starting dose, out of order, or "dosage"', () => {
    const noStart = validateDefinition(
      cycle({ default: 'X', dose_steps: [{ from_week: 3, dose: '1' }] }),
    );
    expect(noStart.ok || noStart.issues.map((i) => i.path)).toContain(
      'schedule.sessions.0.slots.0.dose',
    );
    const order = validateDefinition(
      cycle({
        default: 'X',
        dose: '1',
        dose_steps: [
          { from_week: 5, dose: '2' },
          { from_week: 5, dose: '3' },
        ],
      }),
    );
    expect(order.ok || order.issues.map((i) => i.path)).toContain(
      'schedule.sessions.0.slots.0.dose_steps.1.from_week',
    );
    const legacy = validateDefinition(cycle({ default: 'X', dosage: '1' }));
    expect(legacy.ok).toBe(false);
  });

  it('gives the dose in force by week of the block', () => {
    const slot = {
      dose: '250 mg',
      dose_steps: [
        { from_week: 3, dose: '500 mg' },
        { from_week: 5, dose: '125 mg' },
      ],
    };
    expect(doseFor(slot, '2026-12-01', '2026-12-01')).toBe('250 mg'); // day 1
    expect(doseFor(slot, '2026-12-14', '2026-12-01')).toBe('250 mg'); // day 14, week 2
    expect(doseFor(slot, '2026-12-15', '2026-12-01')).toBe('500 mg'); // day 15, week 3
    expect(doseFor(slot, '2026-12-29', '2026-12-01')).toBe('125 mg'); // week 5
    expect(doseFor(slot, '2026-12-29', null)).toBe('250 mg');
    expect(doseFor({}, '2026-12-29', '2026-12-01')).toBeNull();
  });
});
