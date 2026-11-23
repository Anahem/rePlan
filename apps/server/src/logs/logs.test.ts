import { newId, todayResponseSchema, type BlockDefinitionInput } from '@replan/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dayPlans, events, slotLogs } from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
let ids: Record<string, string>;
const NOV23 = new Date('2026-11-23T10:00:00Z'); // Monday, Europe/London
const AT = '2026-11-23T10:00:00.000Z';

async function item(kind: string, name: string, tags: string[], data: object = {}) {
  const res = await t.call('POST', '/api/library', { kind, name, tags, data });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

function workout(name: string, quads = ids.legPress): BlockDefinitionInput {
  return {
    schema_version: 1,
    kind: 'workout',
    name,
    purpose_tag: 'hypertrophy',
    duration: { weeks: 4 },
    schedule: {
      pattern: 'daily',
      sessions: [
        {
          key: 'legs',
          name: 'Legs',
          slots: [
            { key: 'quads', label: 'Quads', tags: ['quads'], default: quads },
            { key: 'hams', label: 'Hamstrings', tags: ['hamstrings'], default: ids.rdl },
          ],
        },
      ],
    },
  };
}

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

const workoutOf = async (date?: string) =>
  (await today(date)).kinds.find((k) => k.kind === 'workout')!;

function logBody(blockId: string, over: Record<string, unknown> = {}) {
  return {
    id: newId(),
    block_id: blockId,
    date: '2026-11-23',
    session_key: 'legs',
    slot_key: 'quads',
    status: 'done',
    payload: { sets: [{ set_type: 'working', weight_kg: 120, reps: 10 }] },
    logged_at: AT,
    ...over,
  };
}

const eventTypes = () =>
  t.db
    .select()
    .from(events)
    .all()
    .map((e) => e.type);

beforeEach(async () => {
  t = await signedInApp(NOV23);
  ids = {
    legPress: await item('exercise', 'Leg Press', ['quads', 'compound'], {
      movement_pattern: 'squat',
    }),
    hack: await item('exercise', 'Hack Squat', ['quads', 'compound'], {
      movement_pattern: 'squat',
    }),
    ext: await item('exercise', 'Leg Extension', ['quads']),
    rdl: await item('exercise', 'Romanian Deadlift', ['hamstrings']),
    plank: await item('exercise', 'Plank', ['core'], { log_type: 'timed' }),
    shake: await item('staple', 'Protein shake', ['protein']),
  };
});
afterEach(() => t.close());

describe('today and day plans', () => {
  it('shows "no plan" for kinds without an active block', async () => {
    const res = await today();
    expect(res.date).toBe('2026-11-23');
    expect(res.kinds.map((k) => [k.kind, k.block])).toEqual([
      ['workout', null],
      ['skincare', null],
      ['diet', null],
    ]);
  });

  it('keeps day plans from today to 14 days ahead and shows today’s plan with items', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    const w = await workoutOf();
    expect(w.block?.id).toBe(blockId);
    expect(w.plan?.sessions[0]?.slots.map((s) => s.item_id)).toEqual([ids.legPress, ids.rdl]);
    expect(w.items[ids.legPress!]).toMatchObject({ name: 'Leg Press', logType: 'weight_reps' });
    expect(w.prefill[ids.legPress!]?.source).toBe('none');
    const plans = t.db.select().from(dayPlans).where(eq(dayPlans.blockId, blockId)).all();
    expect(plans.map((p) => p.date).sort()).toHaveLength(15);
    // Reading again generates nothing new.
    await today();
    expect(t.db.select().from(dayPlans).all()).toHaveLength(15);
  });

  it('refuses a future date and opens a past date of the block', async () => {
    await activeBlock(workout('Legs block'), '2026-11-20');
    expect((await t.call('GET', '/api/today?date=2026-11-24')).statusCode).toBe(400);
    const past = await workoutOf('2026-11-21');
    expect(past.plan?.sessions).toHaveLength(1);
  });

  it('an edit replaces future plans; today keeps its plan once something is logged', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    await today();
    expect((await t.call('POST', '/api/logs', logBody(blockId))).statusCode).toBe(201);
    const edit = await t.call('PUT', `/api/blocks/${blockId}/definition`, {
      definition: workout('Legs block', ids.hack),
    });
    expect(edit.statusCode, edit.body).toBe(200);
    const w = await workoutOf();
    expect(w.plan?.sessions[0]?.slots[0]?.item_id).toBe(ids.legPress);
    const tomorrow = t.db
      .select()
      .from(dayPlans)
      .where(
        and(
          eq(dayPlans.blockId, blockId),
          eq(dayPlans.date, '2026-11-24'),
          isNull(dayPlans.supersededById),
        ),
      )
      .get();
    expect(
      (tomorrow?.plan as { sessions: { slots: { item_id: string }[] }[] }).sessions[0]?.slots[0]
        ?.item_id,
    ).toBe(ids.hack);
  });

  it('a set logged at 01:30 belongs to the previous day (day end 03:00)', async () => {
    t.setNow(new Date('2026-11-24T01:30:00Z'));
    expect((await today()).date).toBe('2026-11-23');
  });
});

describe('logging', () => {
  it('saves a log once per client ID and writes log.created', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    const body = logBody(blockId);
    const first = await t.call('POST', '/api/logs', body);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ status: 'done', actualItemId: ids.legPress, version: 1 });
    const again = await t.call('POST', '/api/logs', body);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(body.id);
    expect(t.db.select().from(slotLogs).all()).toHaveLength(1);
    expect(eventTypes().filter((e) => e === 'log.created')).toHaveLength(1);
    const w = await workoutOf();
    expect(w.logs.map((l) => l.slotKey)).toEqual(['quads']);
    // Today's own log is not "last time".
    expect(w.prefill[ids.legPress!]?.source).toBe('none');
  });

  it('checks fields by log type and detail level', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    const noWeight = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { payload: { sets: [{ set_type: 'working', reps: 10 }] } }),
    );
    expect(noWeight.statusCode).toBe(400);
    expect(noWeight.json().issues).toEqual([
      { path: 'payload.sets.0.weight_kg', message: 'Enter the weight' },
    ]);
    const setsOnly = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { detail_level: 'sets_only', payload: { set_count: 3 } }),
    );
    expect(setsOnly.statusCode, setsOnly.body).toBe(201);
    const skipped = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { slot_key: 'hams', status: 'skipped_intentional', payload: {} }),
    );
    expect(skipped.statusCode, skipped.body).toBe(201);
    expect(
      (await t.call('POST', '/api/logs', logBody(blockId, { date: '2026-11-24' }))).statusCode,
    ).toBe(400);
    expect(
      (await t.call('POST', '/api/logs', logBody(blockId, { slot_key: 'nope' }))).statusCode,
    ).toBe(400);
  });

  it('swaps: lists alternatives, logs the swap and refuses a different item as done', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    const swaps = await t.call(
      'GET',
      `/api/swaps?block_id=${blockId}&date=2026-11-23&session_key=legs&slot_key=quads`,
    );
    expect(swaps.statusCode, swaps.body).toBe(200);
    expect(swaps.json().options.map((o: { name: string }) => o.name)).toEqual([
      'Hack Squat',
      'Leg Extension',
    ]);
    const asDone = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { actual_item_id: ids.hack }),
    );
    expect(asDone.statusCode).toBe(400);
    const swap = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { status: 'swapped', actual_item_id: ids.hack }),
    );
    expect(swap.statusCode, swap.body).toBe(201);
    expect(swap.json()).toMatchObject({ plannedItemId: ids.legPress, actualItemId: ids.hack });
    expect(eventTypes()).toContain('swap.logged');
    // Used before in this slot: listed first.
    const again = await t.call(
      'GET',
      `/api/swaps?block_id=${blockId}&date=2026-11-23&session_key=legs&slot_key=quads`,
    );
    expect(again.json().options[0]).toMatchObject({ name: 'Hack Squat', lastUsed: AT });
  });

  it('edits make a new version; delete leaves the slot unlogged', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    const first = (await t.call('POST', '/api/logs', logBody(blockId))).json();
    const edit = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, {
        supersedes_id: first.id,
        payload: { sets: [{ weight_kg: 125, reps: 10 }] },
        logged_at: '2026-11-23T10:05:00.000Z',
      }),
    );
    expect(edit.statusCode, edit.body).toBe(201);
    expect(edit.json()).toMatchObject({ version: 2, supersedesId: first.id });
    let w = await workoutOf();
    expect(w.logs).toHaveLength(1);
    expect(w.logs[0]?.payload.sets[0]?.weight_kg).toBe(125);

    const del = await t.call('POST', `/api/logs/${edit.json().id}/delete`, {
      id: newId(),
      logged_at: '2026-11-23T10:06:00.000Z',
    });
    expect(del.statusCode, del.body).toBe(200);
    w = await workoutOf();
    expect(w.logs).toEqual([]);
    expect(t.db.select().from(slotLogs).all()).toHaveLength(3);
    expect(eventTypes()).toEqual(expect.arrayContaining(['log.edited', 'log.deleted']));
  });

  it('acceptance 6: prefill from another block is marked with its name; reading saves nothing', async () => {
    const oldId = await activeBlock(workout('Old block'), '2026-11-10');
    expect(
      (await t.call('POST', '/api/logs', logBody(oldId, { date: '2026-11-20' }))).statusCode,
    ).toBe(201);
    expect((await t.call('POST', `/api/blocks/${oldId}/archive`)).statusCode).toBe(200);
    await activeBlock(workout('New block'));
    await today(); // closes past days (missed rows) first
    const before = t.db.select().from(slotLogs).all().length;
    const w = await workoutOf();
    expect(w.prefill[ids.legPress!]).toMatchObject({
      source: 'other_block',
      blockName: 'Old block',
      purposeTag: 'hypertrophy',
      date: '2026-11-20',
      sets: [{ set_type: 'working', weight_kg: 120, reps: 10 }],
    });
    expect(w.prefill[ids.rdl!]?.source).toBe('none');
    expect(t.db.select().from(slotLogs).all()).toHaveLength(before);
  });

  it('archived blocks refuse new logs', async () => {
    const blockId = await activeBlock(workout('Legs block'));
    await t.call('POST', `/api/blocks/${blockId}/archive`);
    const res = await t.call('POST', '/api/logs', logBody(blockId));
    expect(res.statusCode).toBe(409);
  });

  it('diet: extra sessions leave planned slots alone; staples are offered', async () => {
    const blockId = await activeBlock({
      schema_version: 1,
      kind: 'diet',
      name: 'Cut',
      duration: { open_ended: true },
      schedule: {
        pattern: 'daily',
        sessions: [
          {
            key: 'lunch',
            name: 'Lunch',
            slots: [{ key: 'main', label: 'Main', tags: [], guidance: 'Rice + some protein' }],
          },
        ],
      },
    });
    const extra = await t.call('POST', '/api/logs', {
      id: newId(),
      block_id: blockId,
      date: '2026-11-23',
      slot_key: null,
      extra_session_name: 'Snack',
      status: 'done',
      actual_item_id: ids.shake,
      payload: { text: 'Protein shake' },
      logged_at: AT,
    });
    expect(extra.statusCode, extra.body).toBe(201);
    const main = await t.call('POST', '/api/logs', {
      id: newId(),
      block_id: blockId,
      date: '2026-11-23',
      session_key: 'lunch',
      slot_key: 'main',
      status: 'done',
      payload: { text: 'Dal and rice' },
      logged_at: AT,
    });
    expect(main.statusCode, main.body).toBe(201);
    const diet = (await today()).kinds.find((k) => k.kind === 'diet')!;
    expect(diet.logs.map((l) => l.extraSessionName ?? l.slotKey).sort()).toEqual(['Snack', 'main']);
    expect(diet.staples.map((s) => s.name)).toEqual(['Protein shake']);
  });
});
