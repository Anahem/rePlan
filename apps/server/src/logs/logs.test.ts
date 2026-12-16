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

function routine(name: string, cleanse = ids.gel): BlockDefinitionInput {
  return {
    schema_version: 1,
    kind: 'skincare',
    name,
    purpose_tag: 'barrier repair',
    duration: { weeks: 4 },
    schedule: {
      pattern: 'daily',
      sessions: [
        {
          key: 'pm',
          name: 'PM',
          slots: [
            { key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: cleanse },
            { key: 'active', label: 'Active', tags: ['retinoid'], default: ids.retinal },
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

const skincareOf = async (date?: string) =>
  (await today(date)).kinds.find((k) => k.kind === 'skincare')!;

function logBody(blockId: string, over: Record<string, unknown> = {}) {
  return {
    id: newId(),
    block_id: blockId,
    date: '2026-11-23',
    session_key: 'pm',
    slot_key: 'cleanse',
    status: 'done',
    payload: { notes: 'Fine' },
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
    gel: await item('product', 'Gel Cleanser', ['cleanser', 'gentle']),
    hydrating: await item('product', 'Hydrating Cleanser', ['cleanser', 'gentle']),
    balm: await item('product', 'Balm Cleanser', ['cleanser']),
    retinal: await item('product', 'Retinal 0.1%', ['retinoid']),
    mask: await item('product', 'Clay Mask', ['mask']),
  };
});
afterEach(() => t.close());

describe('today and day plans', () => {
  it('shows "no plan" for kinds without an active block', async () => {
    const res = await today();
    expect(res.date).toBe('2026-11-23');
    expect(res.kinds.map((k) => [k.kind, k.block])).toEqual([
      ['skincare', null],
      ['supplements', null],
      ['cycle', null],
    ]);
  });

  it('keeps day plans from today to 14 days ahead and shows today’s plan with items', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    const w = await skincareOf();
    expect(w.block?.id).toBe(blockId);
    expect(w.plan?.sessions[0]?.slots.map((s) => s.item_id)).toEqual([ids.gel, ids.retinal]);
    expect(w.items[ids.gel!]).toMatchObject({ name: 'Gel Cleanser', kind: 'product' });
    const plans = t.db.select().from(dayPlans).where(eq(dayPlans.blockId, blockId)).all();
    expect(plans.map((p) => p.date).sort()).toHaveLength(15);
    // Reading again generates nothing new.
    await today();
    expect(t.db.select().from(dayPlans).all()).toHaveLength(15);
  });

  it('refuses a future date and opens a past date of the block', async () => {
    await activeBlock(routine('PM routine'), '2026-11-20');
    expect((await t.call('GET', '/api/today?date=2026-11-24')).statusCode).toBe(400);
    const past = await skincareOf('2026-11-21');
    expect(past.plan?.sessions).toHaveLength(1);
  });

  it('an edit replaces future plans; today keeps its plan once something is logged', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    await today();
    expect((await t.call('POST', '/api/logs', logBody(blockId))).statusCode).toBe(201);
    const edit = await t.call('PUT', `/api/blocks/${blockId}/definition`, {
      definition: routine('PM routine', ids.hydrating),
    });
    expect(edit.statusCode, edit.body).toBe(200);
    const w = await skincareOf();
    expect(w.plan?.sessions[0]?.slots[0]?.item_id).toBe(ids.gel);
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
    ).toBe(ids.hydrating);
  });

  it('a log at 01:30 belongs to the previous day (day end 03:00)', async () => {
    t.setNow(new Date('2026-11-24T01:30:00Z'));
    expect((await today()).date).toBe('2026-11-23');
  });
});

describe('logging', () => {
  it('saves a log once per client ID and writes log.created', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    const body = logBody(blockId);
    const first = await t.call('POST', '/api/logs', body);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json()).toMatchObject({ status: 'done', actualItemId: ids.gel, version: 1 });
    const again = await t.call('POST', '/api/logs', body);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(body.id);
    expect(t.db.select().from(slotLogs).all()).toHaveLength(1);
    expect(eventTypes().filter((e) => e === 'log.created')).toHaveLength(1);
    const w = await skincareOf();
    expect(w.logs.map((l) => l.slotKey)).toEqual(['cleanse']);
    expect(w.logs[0]?.payload).toEqual({ schema_version: 1, notes: 'Fine' });
  });

  it('keeps notes only, and checks the date and slot', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    // Fields older app versions sent (workout sets, diet text) are dropped.
    const old = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { detail_level: 'full', payload: { sets: [], text: 'x', notes: 'ok' } }),
    );
    expect(old.statusCode, old.body).toBe(201);
    expect(old.json().payload).toEqual({ schema_version: 1, notes: 'ok' });
    const skipped = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { slot_key: 'active', status: 'skipped_intentional', payload: {} }),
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
    const blockId = await activeBlock(routine('PM routine'));
    const swaps = await t.call(
      'GET',
      `/api/swaps?block_id=${blockId}&date=2026-11-23&session_key=pm&slot_key=cleanse`,
    );
    expect(swaps.statusCode, swaps.body).toBe(200);
    expect(swaps.json().options.map((o: { name: string }) => o.name)).toEqual([
      'Balm Cleanser',
      'Hydrating Cleanser',
    ]);
    const asDone = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { actual_item_id: ids.hydrating }),
    );
    expect(asDone.statusCode).toBe(400);
    const swap = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, { status: 'swapped', actual_item_id: ids.hydrating }),
    );
    expect(swap.statusCode, swap.body).toBe(201);
    expect(swap.json()).toMatchObject({ plannedItemId: ids.gel, actualItemId: ids.hydrating });
    expect(eventTypes()).toContain('swap.logged');
    // Used before in this slot: listed first.
    const again = await t.call(
      'GET',
      `/api/swaps?block_id=${blockId}&date=2026-11-23&session_key=pm&slot_key=cleanse`,
    );
    expect(again.json().options[0]).toMatchObject({ name: 'Hydrating Cleanser', lastUsed: AT });
  });

  it('edits make a new version; delete leaves the slot unlogged', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    const first = (await t.call('POST', '/api/logs', logBody(blockId))).json();
    const edit = await t.call(
      'POST',
      '/api/logs',
      logBody(blockId, {
        supersedes_id: first.id,
        payload: { notes: 'Stung a bit' },
        logged_at: '2026-11-23T10:05:00.000Z',
      }),
    );
    expect(edit.statusCode, edit.body).toBe(201);
    expect(edit.json()).toMatchObject({ version: 2, supersedesId: first.id });
    let w = await skincareOf();
    expect(w.logs).toHaveLength(1);
    expect(w.logs[0]?.payload.notes).toBe('Stung a bit');

    const del = await t.call('POST', `/api/logs/${edit.json().id}/delete`, {
      id: newId(),
      logged_at: '2026-11-23T10:06:00.000Z',
    });
    expect(del.statusCode, del.body).toBe(200);
    w = await skincareOf();
    expect(w.logs).toEqual([]);
    expect(t.db.select().from(slotLogs).all()).toHaveLength(3);
    expect(eventTypes()).toEqual(expect.arrayContaining(['log.edited', 'log.deleted']));
  });

  it('archived blocks refuse new logs', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    await t.call('POST', `/api/blocks/${blockId}/archive`);
    const res = await t.call('POST', '/api/logs', logBody(blockId));
    expect(res.statusCode).toBe(409);
  });

  it('extra sessions leave planned slots alone', async () => {
    const blockId = await activeBlock(routine('PM routine'));
    const extra = await t.call('POST', '/api/logs', {
      id: newId(),
      block_id: blockId,
      date: '2026-11-23',
      slot_key: null,
      extra_session_name: 'Mask',
      status: 'done',
      actual_item_id: ids.mask,
      payload: {},
      logged_at: AT,
    });
    expect(extra.statusCode, extra.body).toBe(201);
    expect((await t.call('POST', '/api/logs', logBody(blockId))).statusCode).toBe(201);
    const skin = await skincareOf();
    expect(skin.logs.map((l) => l.extraSessionName ?? l.slotKey).sort()).toEqual([
      'Mask',
      'cleanse',
    ]);
  });
});
