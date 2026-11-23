import {
  newId,
  pendingResponseSchema,
  replanRequestSchema,
  todayResponseSchema,
  type BlockDefinitionInput,
  type ReplanRequest,
} from '@replan/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  blockRevisions,
  blocks,
  dayPlans,
  events,
  replanRequests,
  slotLogs,
} from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';
import { mockAi, type ReplanAi, type ReplanAiInput } from './ai.js';

let t: TestApp;
let ids: Record<'legPress' | 'hack' | 'rdl' | 'block' | 'diet', string>;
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
  purpose_tag: 'strength',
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

const diet = (): BlockDefinitionInput => ({
  schema_version: 1,
  kind: 'diet',
  name: 'Cut',
  purpose_tag: 'cut',
  duration: { open_ended: true },
  schedule: {
    pattern: 'daily',
    sessions: [
      {
        key: 'dinner',
        name: 'Dinner',
        slots: [{ key: 'main', label: 'Main', tags: [], guidance: 'Protein and veg' }],
      },
    ],
  },
});

async function activeBlock(def: BlockDefinitionInput, start: string) {
  const res = await t.call('POST', '/api/blocks', { definition: def });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  const act = await t.call('POST', `/api/blocks/${id}/activate`, { start_date: start });
  expect(act.statusCode, act.body).toBe(200);
  return id;
}

function log(blockId: string, date: string, over: Record<string, unknown> = {}, time = '18:00') {
  return t.call('POST', '/api/logs', {
    id: newId(),
    block_id: blockId,
    date,
    session_key: 'legs',
    slot_key: 'quads',
    status: 'done',
    payload: { sets: [{ set_type: 'working', weight_kg: 100, reps: 8 }] },
    logged_at: at(date, time).toISOString(),
    ...over,
  });
}

async function pending() {
  const res = await t.call('GET', '/api/replan/pending');
  expect(res.statusCode, res.body).toBe(200);
  return pendingResponseSchema.parse(res.json());
}

async function settle(id: string): Promise<ReplanRequest> {
  for (let i = 0; i < 400; i++) {
    const res = await t.call('GET', `/api/replan/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    const body = replanRequestSchema.parse(res.json());
    if (body.status !== 'received') return body;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('Replan did not finish');
}

async function send() {
  const res = await t.call('POST', '/api/replan');
  expect(res.statusCode, res.body).toBe(202);
  return settle(res.json().id as string);
}

const lockOf = (id: string | undefined) =>
  t.db.select().from(blocks).where(eq(blocks.id, id!)).get()!.lockThrough;
const currentPlans = (blockId: string) =>
  t.db
    .select()
    .from(dayPlans)
    .where(and(eq(dayPlans.blockId, blockId), isNull(dayPlans.supersededById)))
    .all();
const eventTypes = () =>
  t.db
    .select()
    .from(events)
    .all()
    .map((e) => e.type);

const change = (o: Record<string, unknown>) => ({
  change_id: 'c1',
  type: 'swap',
  date: '2026-11-26',
  session_key: 'legs',
  slot_key: 'quads',
  to_date: null,
  to_item: null,
  to_guidance: null,
  reason: 'Variety',
  ...o,
});

/** An app with a workout block started 2026-11-23, logged on the 23rd, missed on the 24th. */
async function setup(ai: ReplanAi | null, env: Record<string, string> = {}) {
  t = await signedInApp(at('2026-11-23'), { replanAi: ai, env });
  ids = {
    legPress: await item('exercise', 'Leg Press', ['quads']),
    hack: await item('exercise', 'Hack Squat', ['quads']),
    rdl: await item('exercise', 'Romanian Deadlift', ['hamstrings']),
    block: '',
    diet: '',
  };
  ids.block = await activeBlock(workout(), '2026-11-23');
  expect((await log(ids.block, '2026-11-23')).statusCode).toBe(201);
  expect((await log(ids.block, '2026-11-23', { slot_key: 'hams' })).statusCode).toBe(201);
  t.setNow(at('2026-11-25'));
}

afterEach(async () => {
  await t?.close();
});

describe('pending changes (SPEC §7)', () => {
  it('counts missed slots, swaps and skips since the last completed replan', async () => {
    await setup(mockAi([{ blocks: [], diet_estimates: [] }]));
    let p = await pending();
    expect(p.count).toBe(2);
    expect(p.items.map((i) => i.text)).toEqual([
      'Missed: Legs · Quads',
      'Missed: Legs · Hamstrings',
    ]);
    expect(p.available).toBe(true);
    expect(p.latest).toBeNull();

    await send();
    p = await pending();
    expect(p.count).toBe(0);
    expect(p.latest).toMatchObject({ status: 'completed', undecided: 1 });

    t.setNow(at('2026-11-25', '12:00'));
    await log(ids.block, '2026-11-25', { status: 'swapped', actual_item_id: ids.hack }, '11:00');
    await log(
      ids.block,
      '2026-11-25',
      { slot_key: 'hams', status: 'skipped_intentional', payload: { sets: [] } },
      '11:30',
    );
    p = await pending();
    expect(p.items.map((i) => i.type)).toEqual(['swapped', 'skipped']);
  });

  it('is unavailable without an AI and refuses without pending changes', async () => {
    await setup(null);
    expect((await pending()).available).toBe(false);
    const res = await t.call('POST', '/api/replan');
    expect(res.statusCode).toBe(503);
    expect(lockOf(ids.block)).toBeNull();
  });
});

describe('acceptance 10: lock on receipt', () => {
  it('locks nothing until the 202; then late logs are refused and corrections flagged', async () => {
    await setup(mockAi([{ blocks: [], diet_estimates: [] }]));
    // Before sending (or if the request never arrives) nothing is locked.
    expect(lockOf(ids.block)).toBeNull();

    const res = await t.call('POST', '/api/replan');
    expect(res.statusCode).toBe(202);
    expect(lockOf(ids.block)).toBe('2026-11-24');
    expect(eventTypes()).toContain('replan.sent');
    await settle(res.json().id);

    const late = await log(ids.block, '2026-11-24');
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('locked');

    const first = t.db
      .select()
      .from(slotLogs)
      .where(and(eq(slotLogs.date, '2026-11-23'), eq(slotLogs.slotKey, 'quads')))
      .get()!;
    const fix = await log(ids.block, '2026-11-23', { supersedes_id: first.id }, '19:00');
    expect(fix.statusCode, fix.body).toBe(201);
    const edited = t.db.select().from(events).where(eq(events.type, 'log.edited')).all();
    expect(edited.at(-1)!.payload).toMatchObject({ after_lock: true });
  });
});

describe('acceptance 11: validation', () => {
  it('drops a swap without the slot tags and a past-date change', async () => {
    await setup(
      mockAi([
        (input: ReplanAiInput) => {
          const payload = input.payload as { blocks: { block_id: string }[] };
          return {
            blocks: [
              {
                block_id: payload.blocks[0]!.block_id,
                summary: 'Swap quads.',
                changes: [
                  change({ change_id: 'c1', to_item: 'Hack Squat' }),
                  change({ change_id: 'c2', date: '2026-11-27', to_item: 'Romanian Deadlift' }),
                  change({ change_id: 'c3', date: '2026-11-24', type: 'drop', slot_key: null }),
                ],
              },
            ],
            diet_estimates: [],
          };
        },
      ]),
    );
    const r = await send();
    expect(r.status).toBe('completed');
    const [p] = r.proposals;
    expect(p!.changes.map((c) => c.change_id)).toEqual(['c1']);
    expect(p!.changes[0]).toMatchObject({
      before: 'Leg Press',
      after: 'Hack Squat',
      flagged: false,
    });
    expect(p!.validationErrors.map((e) => [e.change_id, e.message])).toEqual([
      ['c2', '"Romanian Deadlift" lacks the slot\'s tags: quads'],
      ['c3', '2026-11-24 is in the past'],
    ]);
    // Names, not IDs, went to the AI.
    const sent = JSON.stringify(t.db.select().from(replanRequests).get()!.requestPayload);
    expect(sent).toContain('Leg Press');
    expect(sent).not.toContain(ids.legPress);
  });
});

describe('acceptance 12: decisions', () => {
  const reply = (input: ReplanAiInput) => ({
    blocks: [
      {
        block_id: (input.payload as { blocks: { block_id: string }[] }).blocks[0]!.block_id,
        summary: 'Hack squat on Thursday; rest Friday.',
        changes: [
          change({ change_id: 'c1', to_item: 'Hack Squat' }),
          change({ change_id: 'c2', type: 'drop', date: '2026-11-27', slot_key: null }),
        ],
      },
    ],
    diet_estimates: [],
  });

  it('rejecting changes no day plan', async () => {
    await setup(mockAi([reply]));
    const r = await send();
    const before = currentPlans(ids.block)
      .map((p) => p.id)
      .sort();
    const res = await t.call('POST', `/api/replan/proposals/${r.proposals[0]!.id}/decision`, {
      action: 'reject',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('rejected');
    expect(
      currentPlans(ids.block)
        .map((p) => p.id)
        .sort(),
    ).toEqual(before);
    expect(eventTypes()).toContain('proposal.decided');
    const again = await t.call('POST', `/api/replan/proposals/${r.proposals[0]!.id}/decision`, {
      action: 'accept',
    });
    expect(again.statusCode).toBe(409);
  });

  it('accepting writes new day plans linked to the proposal and a replan revision', async () => {
    await setup(mockAi([reply]));
    const r = await send();
    const pid = r.proposals[0]!.id;
    const res = await t.call('POST', `/api/replan/proposals/${pid}/decision`, { action: 'accept' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('accepted');

    const replanned = currentPlans(ids.block).filter((p) => p.source === 'replan');
    expect(replanned.map((p) => p.date).sort()).toEqual(['2026-11-26', '2026-11-27']);
    expect(replanned.every((p) => p.replanProposalId === pid)).toBe(true);
    const rev = t.db
      .select()
      .from(blockRevisions)
      .where(eq(blockRevisions.reason, 'replan'))
      .get()!;
    expect(rev.replanProposalId).toBe(pid);
    expect(replanned.every((p) => p.revisionId === rev.id)).toBe(true);

    const planOf = (date: string) =>
      currentPlans(ids.block).find((p) => p.date === date)!.plan as {
        sessions: { slots: { item_id: string }[] }[];
      };
    expect(planOf('2026-11-26').sessions[0]!.slots[0]!.item_id).toBe(ids.hack);
    expect(planOf('2026-11-27').sessions).toEqual([]);
    // The day plan job leaves replan rows alone as days pass.
    t.setNow(at('2026-11-26'));
    expect((await t.call('GET', '/api/today')).statusCode).toBe(200);
    expect(planOf('2026-11-26').sessions[0]!.slots[0]!.item_id).toBe(ids.hack);
    expect(planOf('2026-11-27').sessions).toEqual([]);

    // An edit afterwards replaces the definition, so future plans regenerate from it.
    const def = workout() as { name: string };
    def.name = 'Legs v2';
    const edit = await t.call('PUT', `/api/blocks/${ids.block}/definition`, { definition: def });
    expect(edit.statusCode, edit.body).toBe(200);
    await t.call('GET', '/api/today');
    expect(planOf('2026-11-27').sessions).toHaveLength(1);
    expect(currentPlans(ids.block).find((p) => p.date === '2026-11-27')!.source).toBe('generated');
  });

  it('accept selected applies only ticked changes, with edits', async () => {
    await setup(mockAi([reply]));
    const r = await send();
    const p = r.proposals[0]!;
    expect(p.changes[0]!.alternatives.map((a) => a.name)).toEqual(['Hack Squat']);
    const bad = await t.call('POST', `/api/replan/proposals/${p.id}/decision`, {
      action: 'accept_selected',
      change_ids: ['c1'],
      edits: [{ change_id: 'c1', to_item_id: ids.rdl }],
    });
    expect(bad.statusCode).toBe(400);
    const res = await t.call('POST', `/api/replan/proposals/${p.id}/decision`, {
      action: 'accept_selected',
      change_ids: ['c2'],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('edited');
    expect(
      currentPlans(ids.block)
        .filter((x) => x.source === 'replan')
        .map((x) => x.date),
    ).toEqual(['2026-11-27']);
  });

  it('flags a change on a slot logged after sending and leaves it out of accept', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const ai = mockAi([
      (input) => ({
        blocks: [
          {
            block_id: (input.payload as { blocks: { block_id: string }[] }).blocks[0]!.block_id,
            summary: 'Hack squat today.',
            changes: [change({ date: '2026-11-25', to_item: 'Hack Squat' })],
          },
        ],
        diet_estimates: [],
      }),
    ]);
    const slow: ReplanAi = {
      model: ai.model,
      propose: async (input) => {
        await gate;
        return ai.propose(input);
      },
    };
    await setup(slow);
    const res = await t.call('POST', '/api/replan');
    expect(res.statusCode).toBe(202);
    // Logged while the AI is thinking.
    t.setNow(at('2026-11-25', '10:30'));
    expect((await log(ids.block, '2026-11-25', {}, '10:20')).statusCode).toBe(201);
    release();
    const r = await settle(res.json().id);
    const p = r.proposals[0]!;
    expect(p.changes[0]!.flagged).toBe(true);
    const acc = await t.call('POST', `/api/replan/proposals/${p.id}/decision`, {
      action: 'accept',
    });
    expect(acc.json().decision.accepted).toEqual([]);
    expect(currentPlans(ids.block).some((x) => x.source === 'replan')).toBe(false);
  });
});

describe('the AI call', () => {
  it('retries once on an unreadable reply, then fails and keeps the lock', async () => {
    const ai = mockAi(['not json', 'still not json']);
    await setup(ai);
    const r = await send();
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/could not be read/);
    expect(ai.calls).toHaveLength(2);
    expect(lockOf(ids.block)).toBe('2026-11-24');
    expect(eventTypes()).toContain('replan.failed');
    // Tokens from failed calls still count.
    expect(t.db.select().from(replanRequests).get()!.inputTokens).toBe(2000);

    const retry = await t.call('POST', `/api/replan/${r.id}/retry`);
    expect(retry.statusCode).toBe(202);
    expect((await settle(r.id)).status).toBe('failed');
  });

  it('succeeds on the second try', async () => {
    const ai = mockAi(['oops', { blocks: [], diet_estimates: [] }]);
    await setup(ai);
    const r = await send();
    expect(r.status).toBe('completed');
    expect(r.proposals[0]!.summary).toBe('No changes proposed.');
    expect(eventTypes()).toContain('replan.received');
  });

  it('records an AI error as a failure', async () => {
    await setup(mockAi([new Error('overloaded')]));
    const r = await send();
    expect(r).toMatchObject({ status: 'failed', error: 'overloaded' });
  });
});

describe('diet estimates', () => {
  it('saves an accepted estimate as a new version of the meal log', async () => {
    const ai = mockAi([
      (input) => {
        const blocksIn = (
          input.payload as { blocks: { kind: string; meals_to_estimate?: { log_id: string }[] }[] }
        ).blocks;
        const meal = blocksIn.find((b) => b.kind === 'diet')!.meals_to_estimate![0]!;
        return {
          blocks: [],
          diet_estimates: [
            { log_id: meal.log_id, rating: 'off', kcal_low: 900, kcal_high: 1200, note: 'Fried.' },
          ],
        };
      },
    ]);
    await setup(ai);
    ids.diet = await activeBlock(diet(), '2026-11-25');
    const meal = await t.call('POST', '/api/logs', {
      id: newId(),
      block_id: ids.diet,
      date: '2026-11-25',
      session_key: 'dinner',
      slot_key: 'main',
      status: 'done',
      payload: { text: 'Burger and fries' },
      logged_at: at('2026-11-25', '09:00').toISOString(),
    });
    expect(meal.statusCode, meal.body).toBe(201);
    const p = await pending();
    expect(p.items.some((i) => i.type === 'meal_estimate')).toBe(true);

    const r = await send();
    const dp = r.proposals.find((x) => x.kind === 'diet')!;
    expect(dp.changes[0]).toMatchObject({ type: 'estimate', after: 'Off plan, 900–1200 kcal' });
    const res = await t.call('POST', `/api/replan/proposals/${dp.id}/decision`, {
      action: 'accept',
    });
    expect(res.statusCode, res.body).toBe(200);
    const today = todayResponseSchema.parse((await t.call('GET', '/api/today')).json());
    const l = today.kinds.find((k) => k.kind === 'diet')!.logs[0]!;
    expect(l).toMatchObject({
      valueSource: 'ai_estimate',
      aiEstimate: { rating: 'off', kcal_low: 900, kcal_high: 1200 },
      version: 2,
    });
    expect(l.payload.text).toBe('Burger and fries');
  });
});

describe('acceptance 17: cost cap', () => {
  it('refuses once the monthly cap is reached, locking nothing', async () => {
    await setup(mockAi([{ blocks: [], diet_estimates: [] }]), { AI_MONTHLY_CAP_GBP: '0.01' });
    await send();
    const spent = (await pending()).cap;
    expect(spent.reached).toBe(true);
    expect(spent.spentGbp).toBeGreaterThan(0.01);

    t.setNow(at('2026-11-26'));
    const requests = t.db.select().from(replanRequests).all().length;
    const res = await t.call('POST', '/api/replan');
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('cost_cap');
    expect(lockOf(ids.block)).toBe('2026-11-24'); // not moved to the 25th
    expect(t.db.select().from(replanRequests).all()).toHaveLength(requests);

    // A new month starts a new budget.
    t.setNow(at('2026-12-02'));
    expect((await pending()).cap.reached).toBe(false);
  });

  it('a zero cap refuses the first request', async () => {
    await setup(mockAi([{ blocks: [], diet_estimates: [] }]), { AI_MONTHLY_CAP_GBP: '0' });
    const res = await t.call('POST', '/api/replan');
    expect(res.statusCode).toBe(409);
    expect(lockOf(ids.block)).toBeNull();
  });
});
