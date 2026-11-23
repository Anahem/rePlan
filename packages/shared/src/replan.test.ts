import { describe, expect, it } from 'vitest';
import type { DayPlan } from './logging.js';
import {
  applyChanges,
  checkMoveTarget,
  costGbp,
  hasAmounts,
  monthOf,
  nextLock,
  parseAiReply,
  validateChanges,
  validateEstimates,
  type ValidateContext,
} from './replan.js';

const plan = (sessions: DayPlan['sessions']): DayPlan => ({ schema_version: 1, sessions });

const legs = {
  key: 'legs',
  name: 'Legs',
  slots: [
    { key: 'squat', label: 'Squat', tags: ['squat'], item_id: 'BACK', guidance: null },
    { key: 'hinge', label: 'Hinge', tags: ['hinge'], item_id: 'RDL', guidance: null },
  ],
};
const dinner = {
  key: 'dinner',
  name: 'Dinner',
  slots: [{ key: 'main', label: 'Main', tags: [], item_id: null, guidance: 'Protein and veg' }],
};

const plans: Record<string, DayPlan> = {
  '2026-12-01': plan([legs]),
  '2026-12-02': plan([legs]),
  '2026-12-03': plan([]),
  '2026-12-04': plan([dinner]),
};

const items = {
  front: { id: 'FRONT', name: 'Front Squat', tags: ['squat', 'barbell'], archived: false },
  goblet: { id: 'GOBLET', name: 'Goblet Squat', tags: ['squat'], archived: true },
  curl: { id: 'CURL', name: 'Curl', tags: ['arms'], archived: false },
};

function ctx(over: Partial<ValidateContext> = {}): ValidateContext {
  return {
    today: '2026-12-02',
    block: {
      id: 'B',
      kind: 'workout',
      status: 'active',
      startDate: '2026-11-01',
      endDate: '2026-12-31',
      pauses: [],
    },
    planOn: (d) => plans[d] ?? null,
    loggedToday: new Set(),
    findItem: (name) =>
      Object.values(items).find((i) => i.name.toLowerCase() === name.toLowerCase()) ?? null,
    itemName: (id) => ({ BACK: 'Back Squat', RDL: 'Romanian Deadlift' })[id] ?? id,
    ...over,
  };
}

const change = (o: Record<string, unknown>) => ({
  change_id: 'c1',
  type: 'swap',
  date: '2026-12-02',
  session_key: 'legs',
  slot_key: 'squat',
  to_date: null,
  to_item: null,
  to_guidance: null,
  reason: 'Because',
  ...o,
});

describe('validateChanges (SPEC §7, acceptance 11)', () => {
  it('keeps a valid swap and resolves the item', () => {
    const r = validateChanges([change({ to_item: 'front squat' })], ctx());
    expect(r.errors).toEqual([]);
    expect(r.changes[0]).toMatchObject({
      to_item_id: 'FRONT',
      before: 'Back Squat',
      after: 'Front Squat',
    });
  });

  it('drops a swap to an item without the slot tags', () => {
    const r = validateChanges([change({ slot_key: 'hinge', to_item: 'Front Squat' })], ctx());
    expect(r.changes).toEqual([]);
    expect(r.errors[0]!.message).toMatch(/lacks the slot's tags: hinge/);
  });

  it('drops archived and unknown items', () => {
    const r = validateChanges(
      [change({ to_item: 'Goblet Squat' }), change({ change_id: 'c2', to_item: 'Nope' })],
      ctx(),
    );
    expect(r.errors.map((e) => e.message)).toEqual([
      '"Goblet Squat" is archived',
      'Unknown item "Nope"',
    ]);
  });

  it('drops a change on a past date or outside the block', () => {
    const r = validateChanges(
      [
        change({ date: '2026-12-01', to_item: 'Front Squat' }),
        change({ change_id: 'c2', type: 'drop', date: '2027-01-05' }),
      ],
      ctx(),
    );
    expect(r.changes).toEqual([]);
    expect(r.errors.map((e) => e.message)).toEqual([
      '2026-12-01 is in the past',
      '2027-01-05 is outside the block',
    ]);
  });

  it('refuses today’s logged slots, including a whole-session change', () => {
    const c = ctx({ loggedToday: new Set(['legs|hinge']) });
    const r = validateChanges(
      [
        change({ to_item: 'Front Squat' }),
        change({ change_id: 'c2', type: 'drop', slot_key: null }),
      ],
      c,
    );
    expect(r.changes.map((x) => x.change_id)).toEqual(['c1']);
    expect(r.errors[0]!.message).toBe('Touches a slot already logged today');
  });

  it('drops dosage fields and malformed changes', () => {
    const r = validateChanges(
      [change({ weight: 80 }), { change_id: 'c2', type: 'teleport' }],
      ctx(),
    );
    expect(r.errors.map((e) => e.message)).toEqual(['Dosage field "weight"', 'Malformed change']);
  });

  it('checks moves: free target, not paused, inside the block', () => {
    const ok = validateChanges(
      [change({ type: 'move', slot_key: null, to_date: '2026-12-03' })],
      ctx(),
    );
    expect(ok.changes[0]!.after).toBe('Moved to 2026-12-03');
    const taken = validateChanges(
      [change({ type: 'move', slot_key: null, to_date: '2026-12-01' })],
      ctx({ today: '2026-11-30' }),
    );
    expect(taken.errors[0]!.message).toBe('2026-12-01 already has that session');
    const paused = ctx({
      block: { ...ctx().block, pauses: [{ startDate: '2026-12-03', endDate: null }] },
    });
    expect(checkMoveTarget('2026-12-03', '2026-12-02', 'legs', null, paused)).toBe(
      '2026-12-03 is inside a pause',
    );
  });

  it('allows guidance on diet blocks only, without amounts', () => {
    const diet = ctx({ block: { ...ctx().block, kind: 'diet' } });
    const g = (to_guidance: string) =>
      change({
        type: 'guidance',
        date: '2026-12-04',
        session_key: 'dinner',
        slot_key: 'main',
        to_guidance,
      });
    expect(validateChanges([g('Light carbs')], diet).changes).toHaveLength(1);
    expect(validateChanges([g('200 g rice')], diet).errors[0]!.message).toMatch(/amounts/);
    expect(validateChanges([g('Light carbs')], ctx()).errors[0]!.message).toMatch(/diet/);
  });

  it('drops a later change on the same target', () => {
    const r = validateChanges(
      [
        change({ to_item: 'Front Squat' }),
        change({ change_id: 'c2', type: 'drop', slot_key: null }),
      ],
      ctx(),
    );
    expect(r.errors[0]!.message).toBe('Conflicts with an earlier change');
  });
});

describe('validateEstimates', () => {
  const targets = new Map([
    [
      'L1',
      {
        logId: 'L1',
        blockId: 'D',
        date: '2026-12-01',
        sessionKey: 'lunch',
        slotKey: 'main',
        sessionName: 'Lunch',
        slotLabel: 'Main',
        text: 'Burger and fries',
      },
    ],
  ]);
  it('keeps listed meals and drops the rest', () => {
    const r = validateEstimates(
      [
        { log_id: 'L1', rating: 'off', kcal_low: 900, kcal_high: 1200.4, note: 'Fried' },
        { log_id: 'L2', rating: 'off', kcal_low: 1, kcal_high: 2, note: '' },
        { log_id: 'L1', rating: 'great', kcal_low: 1, kcal_high: 2, note: '' },
      ],
      targets,
    );
    expect(r.byBlock.get('D')![0]).toMatchObject({
      type: 'estimate',
      log_id: 'L1',
      estimate: { rating: 'off', kcal_low: 900, kcal_high: 1200 },
    });
    expect(r.errors.get('')!.map((e) => e.message)).toEqual([
      'Estimate for a meal that was not listed',
      'Malformed estimate',
    ]);
  });
  it('refuses an upside-down range', () => {
    const r = validateEstimates(
      [{ log_id: 'L1', rating: 'off', kcal_low: 900, kcal_high: 100, note: '' }],
      targets,
    );
    expect(r.errors.get('D')![0]!.message).toBe('Bad kcal range');
  });
});

describe('applyChanges', () => {
  const valid = (raws: unknown[]) => validateChanges(raws, ctx()).changes;

  it('swaps, moves and drops without touching the inputs', () => {
    const changes = valid([
      change({ to_item: 'Front Squat' }),
      change({ change_id: 'c2', type: 'move', slot_key: 'hinge', to_date: '2026-12-03' }),
    ]);
    const r = applyChanges((d) => plans[d] ?? null, changes);
    expect(r.skipped).toEqual([]);
    expect(r.plans.get('2026-12-02')!.sessions[0]!.slots).toEqual([
      { key: 'squat', label: 'Squat', tags: ['squat'], item_id: 'FRONT', guidance: null },
    ]);
    expect(r.plans.get('2026-12-03')!.sessions).toEqual([
      {
        key: 'legs',
        name: 'Legs',
        slots: [
          {
            key: 'hinge',
            label: 'Hinge',
            tags: ['hinge'],
            item_id: 'RDL',
            guidance: null,
            moved_from: '2026-12-02',
          },
        ],
      },
    ]);
    expect(plans['2026-12-02']!.sessions[0]!.slots).toHaveLength(2);
  });

  it('drops a whole session and skips what no longer applies', () => {
    const [drop] = valid([change({ type: 'drop', slot_key: null })]);
    const r = applyChanges((d) => (d === '2026-12-02' ? plan([]) : (plans[d] ?? null)), [drop!]);
    expect(r.skipped).toEqual(['c1']);
    const ok = applyChanges((d) => plans[d] ?? null, [drop!]);
    expect(ok.plans.get('2026-12-02')!.sessions).toEqual([]);
  });
});

describe('helpers', () => {
  it('parses the reply loosely and refuses non-JSON', () => {
    expect(parseAiReply('not json')).toBeNull();
    expect(parseAiReply('{"blocks":"x"}')).toBeNull();
    expect(parseAiReply('{"blocks":[{"block_id":"B","changes":[1]}]}')).toEqual({
      blocks: [{ block_id: 'B', changes: [1] }],
    });
  });
  it('prices tokens', () => {
    expect(costGbp({ inputPerMTok: 1.6, outputPerMTok: 8 }, 10_000, 2_000)).toBeCloseTo(0.032);
  });
  it('finds the month in a time zone', () => {
    expect(monthOf(new Date('2026-11-30T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-12');
  });
  it('locks through yesterday and never moves back', () => {
    expect(nextLock('2026-12-02', null)).toBe('2026-12-01');
    expect(nextLock('2026-12-02', '2026-12-05')).toBe('2026-12-05');
  });
  it('spots amounts', () => {
    expect(hasAmounts('3x10 squats')).toBe(true);
    expect(hasAmounts('Two eggs')).toBe(false);
  });
});
