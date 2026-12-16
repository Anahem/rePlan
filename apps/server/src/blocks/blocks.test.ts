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
    hydrating: await item('product', 'Hydrating Serum', ['serum', 'hydrating']),
    retinal: await item('product', 'Retinal 0.1%', ['retinoid']),
    niacinamide: await item('product', 'Niacinamide Serum', ['serum']),
    cleanser: await item('product', 'Gel Cleanser', ['cleanser']),
  };
});
afterEach(() => t.close());

/** The SPEC §4 example, with names (import form) or IDs (stored form). */
function example(byId: boolean, over: Partial<BlockDefinitionInput> = {}): BlockDefinitionInput {
  return {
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
                key: 'serum',
                label: 'Serum',
                tags: ['serum', 'hydrating'],
                default: byId ? ids.hydrating : 'Hydrating Serum',
              },
              {
                key: 'treat',
                label: 'Treatment',
                tags: ['retinoid'],
                default: byId ? ids.retinal : 'Retinal 0.1%',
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
      kind: 'skincare',
      name: 'Barrier repair Jan–Mar',
      latestVersion: 1,
      version: 1,
    });
    expect(b.revisions).toMatchObject([
      { version: 1, reason: 'build', effectiveFrom: '2026-11-23' },
    ]);
    expect(b.items[ids.hydrating!]).toMatchObject({ name: 'Hydrating Serum' });
    expect(eventTypes()).toEqual(['block.created']);
  });

  it('rejects unknown items and dosage with paths', async () => {
    const bad = example(true);
    (
      bad.schedule as { days: { mon: { slots: { default?: string }[] }[] } }
    ).days.mon[0]!.slots[0]!.default = 'no-such-item';
    const res = await t.call('POST', '/api/blocks', { definition: bad });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: 'invalid_definition',
      issues: [{ path: 'schedule.days.mon.0.slots.0.default' }],
    });
    const dosage = await t.call('POST', '/api/blocks', {
      definition: { ...example(true), sets: 3 },
    });
    expect(dosage.json().issues[0].path).toBe('sets');
  });

  it('editing makes a new revision effective today; identical saves do nothing', async () => {
    const b = await draft();
    const def = example(true, { name: 'Barrier repair v2' });
    const res = await t.call('PUT', `/api/blocks/${b.id}/definition`, { definition: def });
    const after = blockDetailSchema.parse(res.json());
    expect(after).toMatchObject({ name: 'Barrier repair v2', latestVersion: 2 });
    expect(after.revisions.map((r) => [r.version, r.reason])).toEqual([
      [2, 'edit'],
      [1, 'build'],
    ]);
    await t.call('PUT', `/api/blocks/${b.id}/definition`, { definition: def });
    expect((await t.call('GET', `/api/blocks/${b.id}`)).json().latestVersion).toBe(2);
    // Old revisions stay readable.
    expect((await t.call('GET', `/api/blocks/${b.id}?version=1`)).json().definition.name).toBe(
      'Barrier repair Jan–Mar',
    );
  });

  it('resolves merged items to the survivor', async () => {
    const dupe = await item('product', 'Hydrating serum (old)', ['serum', 'hydrating']);
    await t.call('POST', '/api/library/merge', { sourceId: dupe, targetId: ids.hydrating });
    const def = example(true);
    (
      def.schedule as { days: { mon: { slots: { default?: string }[] }[] } }
    ).days.mon[0]!.slots[0]!.default = dupe;
    const b = blockDetailSchema.parse(
      (await t.call('POST', '/api/blocks', { definition: def })).json(),
    );
    expect(Object.keys(b.items)).toContain(ids.hydrating);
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
    const today = await draft({ duration: { open_ended: true }, kind: 'skincare' });
    expect((await t.call('POST', `/api/blocks/${today.id}/activate`, {})).statusCode).toBe(409);
  });

  it('acceptance 3: a second active skincare block is refused unless the first is archived or the new one is queued', async () => {
    const first = await draft();
    await t.call('POST', `/api/blocks/${first.id}/activate`, {});
    const second = await draft({ name: 'Calm skin' });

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
      name: 'Barrier repair Jan–Mar',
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
    def.schedule.days.mon[0]!.slots[0]!.default = '  niacinamde   SERUM ';
    def.schedule.days.mon[0]!.slots[0]!.tags = ['serum'];
    const p = await preview(def);
    expect(p.valid).toBe(true);
    expect(p.unmatched).toHaveLength(1);
    expect(p.unmatched[0]).toMatchObject({
      name: 'niacinamde   SERUM',
      paths: ['schedule.days.mon.0.slots.0.default'],
    });
    expect(p.unmatched[0]!.suggestions[0]).toMatchObject({
      name: 'Niacinamide Serum',
      id: ids.niacinamide,
    });
    expect(p.matched['Retinal 0.1%']).toMatchObject({ id: ids.retinal });

    // Confirming without a fix is refused.
    expect((await t.call('POST', `/api/imports/${p.importId}/confirm`, {})).json().error).toBe(
      'unresolved_names',
    );

    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {
      fixes: { 'niacinamde   SERUM': { action: 'map', itemId: ids.niacinamide } },
    });
    expect(done.statusCode, done.body).toBe(200);
    const block = blockDetailSchema.parse(
      (await t.call('GET', `/api/blocks/${done.json().blockId}`)).json(),
    );
    expect(block).toMatchObject({ status: 'draft' });
    expect(block.revisions[0]).toMatchObject({ version: 1, reason: 'import' });
    expect(Object.keys(block.items)).toEqual([ids.niacinamide, ids.retinal]);

    const niacinamide = t.db
      .select()
      .from(libraryItems)
      .all()
      .find((i) => i.id === ids.niacinamide)!;
    expect(niacinamide.aliases).toEqual(['niacinamde SERUM']);

    const again = await preview(def);
    expect(again.unmatched).toEqual([]);
    expect(again.matched['niacinamde   SERUM']).toMatchObject({ id: ids.niacinamide });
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
      key: 'spf',
      label: 'SPF',
      tags: ['spf'],
      default: 'Mineral Sunscreen',
    });
    def.schedule.days.mon[0]!.slots[1]!.tags = ['retinoid', 'mineral'];
    const p = await preview(def);
    expect(p.unmatched.map((u) => u.name)).toEqual(['Mineral Sunscreen']);
    expect(p.unmatched[0]!.tags).toEqual(['spf']);
    expect(p.warnings.map((w) => w.path)).toEqual([
      'schedule.days.mon.0.slots.1.tags',
      'schedule.days.mon.0.slots.1.default',
      'schedule.days.mon.0.slots.2.tags',
    ]);
    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {
      fixes: {
        'Mineral Sunscreen': {
          action: 'create',
          tags: ['spf', 'mineral'],
        },
      },
    });
    expect(done.statusCode, done.body).toBe(200);
    const created = t.db
      .select()
      .from(libraryItems)
      .all()
      .find((i) => i.name === 'Mineral Sunscreen')!;
    expect(created).toMatchObject({
      source: 'import',
      kind: 'product',
      tags: ['mineral', 'spf'],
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
    expect(exported.name).toBe('Barrier repair Jan–Mar');
    expect(exported.schedule.days.mon[0].slots.map((s: { default: string }) => s.default)).toEqual([
      'Hydrating Serum',
      'Retinal 0.1%',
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
      'name,kind,tags,aliases,brand,notes',
      'Azelaic Acid 10%,product,treatment;azelaic,,The Ordinary,Alternate nights',
      'hydrating serum,product,serum,,,',
      'Mystery,food,,,,',
      'Niacinamide 10%,product,serum;niacinamide,Niacin serum,,',
    ].join('\n');
    const res = await t.call('POST', '/api/imports/library', { raw: csv });
    const p = res.json();
    expect(p.rows.map((r: { line: number; status: string }) => [r.line, r.status])).toEqual([
      [2, 'new'],
      [3, 'exists'],
      [4, 'error'],
      [5, 'new'],
    ]);
    expect(p.rows[1].existing).toMatchObject({ name: 'Hydrating Serum' });
    const done = await t.call('POST', `/api/imports/${p.importId}/confirm`, {});
    expect(done.json()).toEqual({ created: 2 });
    const azelaic = t.db
      .select()
      .from(libraryItems)
      .all()
      .find((i) => i.name === 'Azelaic Acid 10%')!;
    expect(azelaic).toMatchObject({
      source: 'import',
      tags: ['azelaic', 'treatment'],
      data: { brand: 'The Ordinary', notes: 'Alternate nights' },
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

describe('supplements and cycle blocks with doses (DECISIONS.md #98)', () => {
  const cycleDef = (compound: string, extra: Record<string, unknown> = {}) => ({
    schema_version: 1,
    kind: 'cycle',
    name: 'Cycle A',
    duration: { weeks: 8 },
    schedule: {
      pattern: 'daily',
      sessions: [
        {
          key: 'am',
          name: 'AM',
          slots: [
            {
              key: 'c',
              label: 'Compound',
              tags: ['compound'],
              default: compound,
              dose: '250 mg',
              dose_steps: [{ from_week: 2, dose: '500 mg' }],
              ...extra,
            },
          ],
        },
      ],
    },
  });

  it('shares one library list between supplements and cycle, refuses other kinds', async () => {
    const compound = await item('supplement', 'Compound A', ['compound']);
    const cycle = await t.call('POST', '/api/blocks', { definition: cycleDef(compound) });
    expect(cycle.statusCode, cycle.body).toBe(201);
    const supps = await t.call('POST', '/api/blocks', {
      definition: { ...cycleDef(compound), kind: 'supplements', name: 'Daily stack' },
    });
    expect(supps.statusCode, supps.body).toBe(201);
    // A skincare product can't go in a cycle slot, nor a supplement in skincare.
    const wrong = await t.call('POST', '/api/blocks', { definition: cycleDef(ids.cleanser!) });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().issues[0].message).toBe('"Gel Cleanser" is not a supplement');
    // Items of different kinds never merge.
    const merge = await t.call('POST', '/api/library/merge', {
      sourceId: compound,
      targetId: ids.cleanser,
    });
    expect(merge.statusCode).toBe(409);
  });

  it('one active block per kind: a cycle and a supplements block run side by side', async () => {
    const compound = await item('supplement', 'Compound A', ['compound']);
    const skin = await draft();
    await t.call('POST', `/api/blocks/${skin.id}/activate`, {});
    for (const kind of ['cycle', 'supplements']) {
      const b = await t.call('POST', '/api/blocks', {
        definition: { ...cycleDef(compound), kind },
      });
      expect((await t.call('POST', `/api/blocks/${b.json().id}/activate`, {})).statusCode).toBe(
        200,
      );
    }
  });

  it('puts the dose for each date in the day plan, stepping by week', async () => {
    const compound = await item('supplement', 'Compound A', ['compound']);
    const b = await t.call('POST', '/api/blocks', { definition: cycleDef(compound) });
    await t.call('POST', `/api/blocks/${b.json().id}/activate`, { start_date: '2026-11-16' });
    const dose = async (date?: string) => {
      const res = await t.call('GET', `/api/today${date ? `?date=${date}` : ''}`);
      const kb = res.json().kinds.find((k: { kind: string }) => k.kind === 'cycle') as {
        plan: { sessions: { slots: { dose: string | null }[] }[] };
      };
      return kb.plan.sessions[0]!.slots[0]!.dose;
    };
    expect(await dose('2026-11-22')).toBe('250 mg'); // day 7, week 1
    expect(await dose()).toBe('500 mg'); // today, 2026-11-23: day 8, week 2
  });

  it('exports and re-imports doses unchanged', async () => {
    const compound = await item('supplement', 'Compound A', ['compound']);
    const b = await t.call('POST', '/api/blocks', { definition: cycleDef(compound) });
    const exported = (await t.call('GET', `/api/blocks/${b.json().id}/export`)).json();
    expect(exported.schedule.sessions[0].slots[0]).toMatchObject({
      default: 'Compound A',
      dose: '250 mg',
      dose_steps: [{ from_week: 2, dose: '500 mg' }],
    });
  });
});
