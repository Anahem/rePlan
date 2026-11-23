import {
  adherenceCounts,
  currentLogs,
  newId,
  todayResponseSchema,
  type BlockDefinitionInput,
} from '@replan/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blocks, dayPlans, events, slotLogs } from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
let ids: Record<string, string>;
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`); // London = UTC in Nov

async function item(kind: string, name: string, tags: string[]) {
  const res = await t.call('POST', '/api/library', { kind, name, tags });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const workout = (): BlockDefinitionInput => ({
  schema_version: 1,
  kind: 'workout',
  name: 'Legs',
  duration: { weeks: 4 },
  schedule: {
    pattern: 'daily',
    sessions: [
      {
        key: 'legs',
        name: 'Legs',
        slots: [
          { key: 'quads', label: 'Quads', tags: ['quads'], default: ids.legPress },
          { key: 'hams', label: 'Hamstrings', tags: ['hamstrings'], default: ids.rdl },
        ],
      },
    ],
  },
});

const skincare = (): BlockDefinitionInput => ({
  schema_version: 1,
  kind: 'skincare',
  name: 'Skin',
  duration: { open_ended: true },
  schedule: {
    pattern: 'daily',
    sessions: [
      {
        key: 'pm',
        name: 'PM',
        slots: [{ key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: ids.gel }],
      },
    ],
  },
});

async function activeBlock(def: BlockDefinitionInput, start?: string) {
  const res = await t.call('POST', '/api/blocks', { definition: def });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  const act = await t.call(
    'POST',
    `/api/blocks/${id}/activate`,
    start ? { start_date: start } : {},
  );
  expect(act.statusCode, act.body).toBe(200);
  return id;
}

async function today(date?: string) {
  const res = await t.call('GET', `/api/today${date ? `?date=${date}` : ''}`);
  expect(res.statusCode, res.body).toBe(200);
  return todayResponseSchema.parse(res.json());
}

const sets = { sets: [{ set_type: 'working', weight_kg: 100, reps: 8 }] };

function log(blockId: string, date: string, over: Record<string, unknown> = {}) {
  return t.call('POST', '/api/logs', {
    id: newId(),
    block_id: blockId,
    date,
    session_key: 'legs',
    slot_key: 'quads',
    status: 'done',
    payload: sets,
    logged_at: at(date, '18:00').toISOString(),
    ...over,
  });
}

const rows = (blockId: string) =>
  t.db.select().from(slotLogs).where(eq(slotLogs.blockId, blockId)).all();
const eventTypes = () =>
  t.db
    .select()
    .from(events)
    .all()
    .map((e) => e.type);

beforeEach(async () => {
  t = await signedInApp(at('2026-11-23'));
  ids = {
    legPress: await item('exercise', 'Leg Press', ['quads']),
    hack: await item('exercise', 'Hack Squat', ['quads']),
    rdl: await item('exercise', 'Romanian Deadlift', ['hamstrings']),
    gel: await item('product', 'Gel Cleanser', ['cleanser']),
    foam: await item('product', 'Foam Cleanser', ['cleanser']),
  };
});
afterEach(() => t.close());

describe('local day (acceptance test 4)', () => {
  it('a set logged at 01:30 belongs to the previous date and is not late', async () => {
    const blockId = await activeBlock(workout(), '2026-11-20');
    t.setNow(at('2026-11-24', '01:30'));
    const view = await today();
    expect(view.date).toBe('2026-11-23');
    const res = await log(blockId, '2026-11-23', {
      logged_at: at('2026-11-24', '01:30').toISOString(),
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ date: '2026-11-23', status: 'done' });
  });
});

describe('closing days (acceptance test 5)', () => {
  it('marks unlogged slots missed once; paused inside a pause; paused stays out of adherence', async () => {
    const blockId = await activeBlock(workout(), '2026-11-20');
    expect((await log(blockId, '2026-11-20')).statusCode).toBe(201); // a late log for one slot
    await today();
    let current = currentLogs(rows(blockId));
    const byStatus = (s: string) => current.filter((l) => l.status === s).length;
    expect(byStatus('missed')).toBe(5); // 3 days × 2 slots, less the one logged
    expect(byStatus('late_logged')).toBe(1);
    await today();
    expect(rows(blockId)).toHaveLength(6); // idempotent

    const pause = await t.call('POST', `/api/blocks/${blockId}/pause`, { reason: 'Travel' });
    expect(pause.statusCode, pause.body).toBe(200);
    t.setNow(at('2026-11-25'));
    const view = await today();
    expect(view.kinds[0]?.paused).toBe(true);
    current = currentLogs(rows(blockId));
    expect(current.filter((l) => l.status === 'paused').map((l) => l.date)).toEqual([
      '2026-11-23',
      '2026-11-23',
      '2026-11-24',
      '2026-11-24',
    ]);
    expect(adherenceCounts(current)).toMatchObject({ planned: 6, paused: 4, missed: 5, done: 1 });
    expect(eventTypes()).toContain('day.closed');
  });

  it('a late log replaces the missed row and is marked late_logged', async () => {
    const blockId = await activeBlock(workout(), '2026-11-20');
    await today();
    const res = await log(blockId, '2026-11-21');
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ status: 'late_logged', version: 2 });
    const view = await today('2026-11-21');
    expect(view.kinds[0]?.logs.map((l) => [l.slotKey, l.status]).sort()).toEqual([
      ['hams', 'missed'],
      ['quads', 'late_logged'],
    ]);
    expect(eventTypes()).toContain('log.late');
    // Skipping a missed slot on purpose is allowed and stays a skip.
    const skip = await log(blockId, '2026-11-21', {
      slot_key: 'hams',
      status: 'skipped_intentional',
      payload: {},
    });
    expect(skip.json().status).toBe('skipped_intentional');
  });
});

describe('lock and corrections (SPEC §5.5, acceptance test 10 lock rules)', () => {
  it('refuses late logs up to lock_through; corrections still work and are flagged', async () => {
    const blockId = await activeBlock(workout(), '2026-11-20');
    const first = await log(blockId, '2026-11-21');
    expect(first.statusCode).toBe(201);
    t.db.update(blocks).set({ lockThrough: '2026-11-22' }).where(eq(blocks.id, blockId)).run();
    await today();
    const late = await log(blockId, '2026-11-22');
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('locked');
    const fix = await log(blockId, '2026-11-21', {
      supersedes_id: first.json().id,
      payload: { sets: [{ weight_kg: 105, reps: 8 }] },
    });
    expect(fix.statusCode, fix.body).toBe(201);
    expect(fix.json().status).toBe('late_logged');
    const edited = t.db.select().from(events).where(eq(events.type, 'log.edited')).all();
    expect(edited.at(-1)?.payload).toMatchObject({ after_lock: true });
    // Today is not locked.
    expect((await log(blockId, '2026-11-23')).statusCode).toBe(201);
  });

  it('archived blocks take corrections but no late logs', async () => {
    const blockId = await activeBlock(workout(), '2026-11-20');
    const first = await log(blockId, '2026-11-20');
    await t.call('POST', `/api/blocks/${blockId}/archive`);
    expect((await log(blockId, '2026-11-21')).json().error).toBe('block_archived');
    const fix = await log(blockId, '2026-11-20', { supersedes_id: first.json().id });
    expect(fix.statusCode, fix.body).toBe(201);
  });
});

describe('pause and resume (SPEC §5.10)', () => {
  it('extends the end date by the paused days when asked', async () => {
    const blockId = await activeBlock(workout()); // 2026-11-23 to 2026-12-20
    expect((await t.call('POST', `/api/blocks/${blockId}/pause`, {})).statusCode).toBe(200);
    expect((await t.call('POST', `/api/blocks/${blockId}/pause`, {})).json().error).toBe(
      'already_paused',
    );
    t.setNow(at('2026-11-26'));
    const res = await t.call('POST', `/api/blocks/${blockId}/resume`, { extend_end: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ startDate: '2026-11-23', endDate: '2026-11-25' });
    const block = (await t.call('GET', `/api/blocks/${blockId}`)).json();
    expect(block.endDate).toBe('2026-12-23');
    expect(block.pauses).toHaveLength(1);
    expect(eventTypes()).toEqual(expect.arrayContaining(['block.paused', 'block.resumed']));
  });

  it('a planned pause with an end date can extend at once; pause all skips paused blocks', async () => {
    const w = await activeBlock(workout());
    const s = await activeBlock(skincare());
    const res = await t.call('POST', `/api/blocks/${w}/pause`, {
      start_date: '2026-11-25',
      end_date: '2026-11-26',
      extend_end: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await t.call('GET', `/api/blocks/${w}`)).json().endDate).toBe('2026-12-22');
    const all = await t.call('POST', '/api/pauses', {});
    expect(all.json().map((p: { blockId: string }) => p.blockId)).toEqual([s]);
    // Resuming a pause that hasn't started cancels it.
    const cancel = await t.call('POST', `/api/blocks/${w}/resume`, {});
    expect(cancel.json()).toMatchObject({ startDate: '2026-11-25', endDate: '2026-11-24' });
    expect((await t.call('GET', `/api/blocks/${w}`)).json().endDate).toBe('2026-12-20');
    expect(
      (await t.call('POST', `/api/blocks/${w}/pause`, { start_date: '2026-11-01' })).statusCode,
    ).toBe(400);
  });
});

describe('default-change prompt', () => {
  it('acceptance 8: three workout swaps prompt; Yes revises from tomorrow, past days unchanged', async () => {
    const blockId = await activeBlock(workout(), '2026-11-20');
    const swap = (date: string) =>
      log(blockId, date, { status: 'swapped', actual_item_id: ids.hack });
    expect((await swap('2026-11-20')).json().promptId).toBeNull();
    expect((await log(blockId, '2026-11-21')).statusCode).toBe(201); // original in between
    expect((await swap('2026-11-22')).json().promptId).toBeNull();
    const third = await swap('2026-11-23');
    expect(third.json().promptId).toEqual(expect.any(String));
    const view = await today();
    expect(view.prompts).toMatchObject([
      {
        itemName: 'Hack Squat',
        plannedName: 'Leg Press',
        slotLabel: 'Quads',
        trigger: 'total',
        count: 3,
      },
    ]);
    const pastPlan = () =>
      t.db
        .select()
        .from(dayPlans)
        .where(
          and(
            eq(dayPlans.blockId, blockId),
            eq(dayPlans.date, '2026-11-22'),
            isNull(dayPlans.supersededById),
          ),
        )
        .get()?.plan as { sessions: { slots: { item_id: string }[] }[] };
    const before = JSON.stringify(pastPlan());

    const yes = await t.call('POST', `/api/swap-prompts/${third.json().promptId}/answer`, {
      response: 'yes',
    });
    expect(yes.statusCode, yes.body).toBe(200);
    expect(yes.json().revisedVersion).toBe(2);
    const detail = (await t.call('GET', `/api/blocks/${blockId}`)).json();
    expect(detail.revisions[0]).toMatchObject({
      version: 2,
      reason: 'default_change',
      effectiveFrom: '2026-11-24',
    });
    const after = await today();
    expect(after.prompts).toEqual([]);
    expect(after.kinds[0]?.plan?.sessions[0]?.slots[0]?.item_id).toBe(ids.legPress); // today unchanged
    expect(JSON.stringify(pastPlan())).toBe(before);
    t.setNow(at('2026-11-24'));
    expect((await today()).kinds[0]?.plan?.sessions[0]?.slots[0]?.item_id).toBe(ids.hack);
  });

  it('acceptance 9: three consecutive skincare swaps prompt; the original resets the count', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-14');
    const use = (date: string, item: string) =>
      t.call('POST', '/api/logs', {
        id: newId(),
        block_id: blockId,
        date,
        session_key: 'pm',
        slot_key: 'cleanse',
        status: item === ids.gel ? 'done' : 'swapped',
        actual_item_id: item,
        logged_at: at(date, '21:00').toISOString(),
      });
    const prompts: (string | null)[] = [];
    for (const [d, i] of [
      ['2026-11-14', ids.foam],
      ['2026-11-15', ids.foam],
      ['2026-11-16', ids.gel],
      ['2026-11-17', ids.foam],
      ['2026-11-18', ids.foam],
      ['2026-11-19', ids.foam],
    ] as const) {
      const res = await use(d, i!);
      expect(res.statusCode, res.body).toBe(201);
      prompts.push(res.json().promptId);
    }
    expect(prompts.map((p) => p !== null)).toEqual([false, false, false, false, false, true]);
  });

  it('Not now starts the count again; Never stops prompts for the slot', async () => {
    const blockId = await activeBlock(workout(), '2026-11-17');
    // Logged as the client does: logged_at is the moment of logging, after the answer.
    let clock = at('2026-11-23', '09:00');
    const swap = (date: string) => {
      clock = new Date(clock.getTime() + 60_000);
      return log(blockId, date, {
        status: 'swapped',
        actual_item_id: ids.hack,
        logged_at: clock.toISOString(),
      });
    };
    await swap('2026-11-17');
    await swap('2026-11-18');
    const p1 = (await swap('2026-11-19')).json().promptId;
    await t.call('POST', `/api/swap-prompts/${p1}/answer`, { response: 'not_now' });
    clock = at('2026-11-23', '10:00'); // the answer's time
    expect((await swap('2026-11-20')).json().promptId).toBeNull();
    expect((await swap('2026-11-21')).json().promptId).toBeNull();
    const p2 = (await swap('2026-11-22')).json().promptId;
    expect(p2).toEqual(expect.any(String));
    await t.call('POST', `/api/swap-prompts/${p2}/answer`, { response: 'never' });
    expect((await swap('2026-11-23')).json().promptId).toBeNull();
    expect(eventTypes().filter((e) => e === 'swap_prompt.answered')).toHaveLength(2);
  });
});
