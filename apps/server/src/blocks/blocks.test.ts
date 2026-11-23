import { blockDetailSchema, importPreviewSchema, type BlockDefinitionInput } from '@replan/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events, imports, libraryItems } from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
let ids: Record<string, string>;

const NOV23 = new Date('2026-11-23T10:00:00Z');

async function item(kind: string, name: string, tags: string[], aliases: string[] = []) {
  const res = await t.call('POST', '/api/library', { kind, name, tags, aliases });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

beforeEach(async () => {
  t = await signedInApp(NOV23);
  ids = {
    legPress: await item('exercise', 'Leg Press', ['quads', 'compound']),
    rdl: await item('exercise', 'Romanian Deadlift', ['hamstrings']),
    bss: await item('exercise', 'Bulgarian Split Squat', ['quads']),
    cleanser: await item('product', 'Gel Cleanser', ['cleanser']),
  };
});
afterEach(() => t.close());

/** The SPEC §4 example, with names (import form) or IDs (stored form). */
function example(byId: boolean, over: Partial<BlockDefinitionInput> = {}): BlockDefinitionInput {
  return {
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
              {
                key: 'quads',
                label: 'Quads',
                tags: ['quads', 'compound'],
                default: byId ? ids.legPress : 'Leg Press',
              },
              {
                key: 'hams',
                label: 'Hamstrings',
                tags: ['hamstrings'],
                default: byId ? ids.rdl : 'Romanian Deadlift',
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
    ...over,
  };
}

async function draft(over: Partial<BlockDefinitionInput> = {}) {
  const res = await t.call('POST', '/api/blocks', { definition: example(true, over) });
  expect(res.statusCode, res.body).toBe(201);
  return blockDetailSchema.parse(res.json());
}

const eventTypes = () =>
  t.db
    .select()
    .from(events)
    .all()
    .map((e) => e.type)
    .filter((e) => e.startsWith('block.') || e.startsWith('import.'));

describe('builder and revisions', () => {
  it('creates a draft with revision 1 and resolves its items', async () => {
    const b = await draft();
    expect(b).toMatchObject({
      status: 'draft',
      kind: 'workout',
      name: 'Hypertrophy Jan–Mar',
      latestVersion: 1,
      version: 1,
    });
    expect(b.revisions).toMatchObject([
      { version: 1, reason: 'build', effectiveFrom: '2026-11-23' },
    ]);
    expect(b.items[ids.legPress!]).toMatchObject({ name: 'Leg Press' });
    expect(eventTypes()).toEqual(['block.created']);
  });

  it('rejects unknown items, wrong kinds and dosage with paths', async () => {
    const bad = example(true);
    (
      bad.schedule as { days: { mon: { slots: { default?: string }[] }[] } }
    ).days.mon[0]!.slots[0]!.default = ids.cleanser;
    const res = await t.call('POST', '/api/blocks', { definition: bad });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: 'invalid_definition',
      issues: [
        {
          path: 'schedule.days.mon.0.slots.0.default',
          message: '"Gel Cleanser" is not a exercise',
        },
      ],
    });
    const dosage = await t.call('POST', '/api/blocks', {
      definition: { ...example(true), sets: 3 },
    });
    expect(dosage.json().issues[0].path).toBe('sets');
  });

  it('editing makes a new revision effective today; identical saves do nothing', async () => {
    const b = await draft();
    const def = example(true, { name: 'Hypertrophy v2' });
    const res = await t.call('PUT', `/api/blocks/${b.id}/definition`, { definition: def });
    const after = blockDetailSchema.parse(res.json());
    expect(after).toMatchObject({ name: 'Hypertrophy v2', latestVersion: 2 });
    expect(after.revisions.map((r) => [r.version, r.reason])).toEqual([
      [2, 'edit'],
      [1, 'build'],
    ]);
    await t.call('PUT', `/api/blocks/${b.id}/definition`, { definition: def });
    expect((await t.call('GET', `/api/blocks/${b.id}`)).json().latestVersion).toBe(2);
    // Old revisions stay readable.
    expect((await t.call('GET', `/api/blocks/${b.id}?version=1`)).json().definition.name).toBe(
      'Hypertrophy Jan–Mar',
    );
  });

  it('resolves merged items to the survivor', async () => {
    const dupe = await item('exercise', 'Leg press machine', ['quads', 'compound']);
    await t.call('POST', '/api/library/merge', { sourceId: dupe, targetId: ids.legPress });
    const def = example(true);
    (
      def.schedule as { days: { mon: { slots: { default?: string }[] }[] } }
    ).days.mon[0]!.slots[0]!.default = dupe;
    const b = blockDetailSchema.parse(
      (await t.call('POST', '/api/blocks', { definition: def })).json(),
    );
    expect(Object.keys(b.items)).toContain(ids.legPress);
  });
});

describe('lifecycle (SPEC §5.2)', () => {
  it('activates with a start date and computes the end date', async () => {
    const b = await draft();
    const res = await t.call('POST', `/api/blocks/${b.id}/activate`, { start_date: '2026-11-30' });
    expect(res.json()).toMatchObject({
      status: 'active',
      startDate: '2026-11-30',
      endDate: '2027-02-07',
    });
    const today = await draft({ duration: { open_ended: true }, kind: 'workout' });
    expect((await t.call('POST', `/api/blocks/${today.id}/activate`, {})).statusCode).toBe(409);
  });

  it('acceptance 3: a second active workout block is refused unless the first is archived or the new one is queued', async () => {
    const first = await draft();
    await t.call('POST', `/api/blocks/${first.id}/activate`, {});
    const second = await draft({ name: 'Strength' });

    const refused = await t.call('POST', `/api/blocks/${second.id}/activate`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('active_exists');

    // Queue: allowed.
    const queued = await t.call('POST', `/api/blocks/${second.id}/queue`);
    expect(queued.json()).toMatchObject({ status: 'draft', queuedAfterBlockId: first.id });

    // Archive the first: the queued one starts the day after it ended (today), i.e. tomorrow.
    const archived = await t.call('POST', `/api/blocks/${first.id}/archive`);
    expect(archived.json()).toMatchObject({ status: 'archived', endDate: '2026-11-23' });
    expect((await t.call('GET', `/api/blocks/${second.id}`)).json()).toMatchObject({
      status: 'active',
      startDate: '2026-11-24',
    });

    // A different kind is independent.
    const skin = await t.call('POST', '/api/blocks', {
      definition: {
        schema_version: 1,
        kind: 'skincare',
        name: 'PM routine',
        duration: { open_ended: true },
        schedule: {
          pattern: 'daily',
          sessions: [
            {
              key: 'pm',
              name: 'PM',
              slots: [
                { key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: ids.cleanser },
              ],
            },
          ],
        },
      },
    });
    expect((await t.call('POST', `/api/blocks/${skin.json().id}/activate`, {})).statusCode).toBe(
      200,
    );
    expect(eventTypes()).toContain('block.queued');
  });

  it('auto-archives at the end date and starts the queued block the next day', async () => {
    const first = await draft({ duration: { weeks: 1 } });
    await t.call('POST', `/api/blocks/${first.id}/activate`, { start_date: '2026-11-23' }); // ends 11-29
    const next = await draft({ name: 'Next', duration: { weeks: 2 } });
    await t.call('POST', `/api/blocks/${next.id}/queue`);

    t.setNow(new Date('2026-11-30T10:00:00Z'));
    const list = (await t.call('GET', '/api/blocks')).json();
    expect(list.find((b: { id: string }) => b.id === first.id)).toMatchObject({
      status: 'archived',
      endDate: '2026-11-29',
    });
    expect(list.find((b: { id: string }) => b.id === next.id)).toMatchObject({
      status: 'active',
      startDate: '2026-11-30',
      endDate: '2026-12-13',
    });
    const auto = t.db
      .select()
      .from(events)
      .all()
      .find((e) => e.type === 'block.archived');
    expect(auto?.payload).toMatchObject({ auto: true });
  });

  it('only one block can be queued after the active one; unqueue frees it', async () => {
    const first = await draft();
    await t.call('POST', `/api/blocks/${first.id}/activate`, {});
    const a = await draft({ name: 'A' });
    const b = await draft({ name: 'B' });
    await t.call('POST', `/api/blocks/${a.id}/queue`);
    expect((await t.call('POST', `/api/blocks/${b.id}/queue`)).json().error).toBe('queue_taken');
    await t.call('DELETE', `/api/blocks/${a.id}/queue`);
    expect((await t.call('POST', `/api/blocks/${b.id}/queue`)).statusCode).toBe(200);
    expect((await t.call('POST', `/api/blocks/${first.id}/queue`)).json().error).toBe('not_draft');
  });

  it('re-runs from the original or latest revision into a new draft', async () => {
    const b = await draft();
    await t.call('POST', `/api/blocks/${b.id}/activate`, {});
    await t.call('PUT', `/api/blocks/${b.id}/definition`, {
      definition: example(true, { name: 'Edited' }),
    });
    expect(
      (
        await t.call('POST', `/api/blocks/${(await draft({ name: 'D' })).id}/rerun`, {
          from: 'latest',
        })
      ).json().error,
    ).toBe('not_started');

    const fromOriginal = blockDetailSchema.parse(
      (await t.call('POST', `/api/blocks/${b.id}/rerun`, { from: 'original' })).json(),
    );
    expect(fromOriginal).toMatchObject({
      status: 'draft',
      name: 'Hypertrophy Jan–Mar',
      originBlockId: b.id,
    });
    expect(fromOriginal.revisions[0]!.reason).toBe('rerun');
    const fromLatest = (
      await t.call('POST', `/api/blocks/${b.id}/rerun`, { from: 'latest' })
    ).json();
    expect(fromLatest.name).toBe('Edited');
    expect(eventTypes()).toContain('block.rerun');
  });

  it('archived blocks cannot be edited', async () => {
    const b = await draft();
    await t.call('POST', `/api/blocks/${b.id}/archive`);
    const res = await t.call('PUT', `/api/blocks/${b.id}/definition`, {
      definition: example(true),
    });
    expect(res.json().error).toBe('archived');
  });
});

describe('import and export (SPEC §4)', () => {
  const preview = async (def: unknown) => {
    const res = await t.call('POST', '/api/imports/blocks', {
      raw: typeof def === 'string' ? def : JSON.stringify(def),
    });
    expect(res.statusCode, res.body).toBe(200);
    return importPreviewSchema.parse(res.json());
  };

  it('acceptance 1: "weight": 80 is rejected with the field path, and the attempt is stored', async () => {
    const def = example(false) as unknown as {
      schedule: { days: { mon: { slots: Record<string, unknown>[] }[] } };
    };
    def.schedule.days.mon[0]!.slots[0]!.weight = 80;
    const p = await preview(def);
    expect(p).toMatchObject({ valid: false, status: 'rejected' });
    expect(p.errors[0]!.path).toBe('schedule.days.mon.0.slots.0.weight');
    expect(t.db.select().from(imports).all()).toHaveLength(1);
    expect(eventTypes()).toEqual(['import.rejected']);
  });

  it('acceptance 2: a misspelt name is suggested, mapping saves the alias, re-import matches', async () => {
    const def = example(false) as unknown as {
      schedule: { days: { mon: { slots: Record<string, unknown>[] }[] } };
    };
    def.schedule.days.mon[0]!.slots[0]!.default = '  bulgarian   split SQAUT ';
    def.schedule.days.mon[0]!.slots[0]!.tags = ['quads'];
    const p = await preview(def);
    expect(p.valid).toBe(true);
    expect(p.unmatched).toHaveLength(1);
    expect(p.unmatched[0]).toMatchObject({
      name: 'bulgarian   split SQAUT',
      paths: ['schedule.days.mon.0.slots.0.default'],
    });
    expect(p.unmatched[0]!.suggestions[0]).toMatchObject({
      name: 'Bulgarian Split Squat',
      id: ids.bss,
    });
    expect(p.matched['Romanian Deadlift']).toMatchObject({ id: ids.rdl });

    // Confirming without a fix is refused.
    expect((await t.call('POST', `/api/imports/${p.importId}/confirm`, {})).json().error).toBe(
      'unresolved_names',
    );

    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {
      fixes: { 'bulgarian   split SQAUT': { action: 'map', itemId: ids.bss } },
    });
    expect(done.statusCode, done.body).toBe(200);
    const block = blockDetailSchema.parse(
      (await t.call('GET', `/api/blocks/${done.json().blockId}`)).json(),
    );
    expect(block).toMatchObject({ status: 'draft' });
    expect(block.revisions[0]).toMatchObject({ version: 1, reason: 'import' });
    expect(Object.keys(block.items)).toEqual([ids.bss, ids.rdl]);

    const bss = t.db
      .select()
      .from(libraryItems)
      .all()
      .find((i) => i.id === ids.bss)!;
    expect(bss.aliases).toEqual(['bulgarian split SQAUT']);

    const again = await preview(def);
    expect(again.unmatched).toEqual([]);
    expect(again.matched['bulgarian   split SQAUT']).toMatchObject({ id: ids.bss });
    expect(eventTypes()).toEqual([
      'import.previewed',
      'block.created',
      'import.completed',
      'import.previewed',
    ]);
  });

  it('creates new items for unmatched names and warns about tags', async () => {
    const def = example(false) as unknown as {
      schedule: { days: { mon: { slots: Record<string, unknown>[] }[] } };
    };
    def.schedule.days.mon[0]!.slots.push({
      key: 'calves',
      label: 'Calves',
      tags: ['calves'],
      default: 'Seated Calf Raise',
    });
    def.schedule.days.mon[0]!.slots[1]!.tags = ['hamstrings', 'machine'];
    const p = await preview(def);
    expect(p.unmatched.map((u) => u.name)).toEqual(['Seated Calf Raise']);
    expect(p.unmatched[0]!.tags).toEqual(['calves']);
    expect(p.warnings.map((w) => w.path)).toEqual([
      'schedule.days.mon.0.slots.1.tags',
      'schedule.days.mon.0.slots.1.default',
      'schedule.days.mon.0.slots.2.tags',
    ]);
    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {
      fixes: {
        'Seated Calf Raise': {
          action: 'create',
          tags: ['calves', 'machine'],
          log_type: 'weight_reps',
          per_side: false,
        },
      },
    });
    expect(done.statusCode, done.body).toBe(200);
    const created = t.db
      .select()
      .from(libraryItems)
      .all()
      .find((i) => i.name === 'Seated Calf Raise')!;
    expect(created).toMatchObject({
      source: 'import',
      kind: 'exercise',
      tags: ['calves', 'machine'],
    });
  });

  it('rejecting the whole import changes nothing', async () => {
    const p = await preview(example(false));
    await t.call('POST', `/api/imports/${p.importId}/reject`);
    expect((await t.call('GET', `/api/imports/${p.importId}`)).json().status).toBe('rejected');
    expect((await t.call('POST', `/api/imports/${p.importId}/confirm`, {})).json().error).toBe(
      'not_previewed',
    );
    expect((await t.call('GET', '/api/blocks')).json()).toEqual([]);
  });

  it('exports any revision with names; a re-uploaded export imports cleanly as a new draft', async () => {
    const b = await draft();
    await t.call('PUT', `/api/blocks/${b.id}/definition`, {
      definition: example(true, { name: 'v2' }),
    });
    const res = await t.call('GET', `/api/blocks/${b.id}/export?version=1`);
    expect(res.headers['content-disposition']).toBe('attachment; filename="v2-v1.json"');
    const exported = res.json();
    expect(exported.name).toBe('Hypertrophy Jan–Mar');
    expect(exported.schedule.days.mon[0].slots.map((s: { default: string }) => s.default)).toEqual([
      'Leg Press',
      'Romanian Deadlift',
    ]);

    const p = await preview(res.body);
    expect(p).toMatchObject({ valid: true, unmatched: [], warnings: [] });
    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {});
    expect(done.statusCode).toBe(200);
    expect(done.json().blockId).not.toBe(b.id);
  });
});

describe('library CSV import', () => {
  it('previews new, existing and invalid rows, then creates only the new ones', async () => {
    const csv = [
      'name,kind,tags,aliases,log_type,per_side,equipment,primary_muscles',
      'Walking Lunge,exercise,quads;single-leg,,weight_reps,true,dumbbell,quadriceps',
      'leg press,exercise,quads,,,,,',
      'Mystery,food,,,,,,',
      'Niacinamide 10%,product,serum;niacinamide,Niacin serum,,,,',
    ].join('\n');
    const res = await t.call('POST', '/api/imports/library', { raw: csv });
    const p = res.json();
    expect(p.rows.map((r: { line: number; status: string }) => [r.line, r.status])).toEqual([
      [2, 'new'],
      [3, 'exists'],
      [4, 'error'],
      [5, 'new'],
    ]);
    expect(p.rows[1].existing).toMatchObject({ name: 'Leg Press' });
    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {});
    expect(done.json()).toEqual({ created: 2 });
    const lunge = t.db
      .select()
      .from(libraryItems)
      .all()
      .find((i) => i.name === 'Walking Lunge')!;
    expect(lunge).toMatchObject({
      source: 'import',
      tags: ['quads', 'single-leg'],
      data: { per_side: true, equipment: 'dumbbell' },
    });
  });

  it('refuses a file without the required columns', async () => {
    const p = (await t.call('POST', '/api/imports/library', { raw: 'title,type\nA,B' })).json();
    expect(p).toMatchObject({
      status: 'rejected',
      errors: [{ path: 'header' }, { path: 'header' }],
    });
  });
});
