import {
  analysisResponseSchema,
  comparisonResponseSchema,
  exerciseHistoryResponseSchema,
  newId,
  parseCsv,
  type BlockDefinitionInput,
} from '@replan/shared';
import { eq } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events, libraryItems } from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
let ids: Record<'squat' | 'press' | 'block', string>;
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`);

async function item(name: string, tags: string[], muscles: string[]) {
  const res = await t.call('POST', '/api/library', {
    kind: 'exercise',
    name,
    tags,
    data: { log_type: 'weight_reps', primary_muscles: muscles },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const workout = (): BlockDefinitionInput => ({
  schema_version: 1,
  kind: 'workout',
  name: 'Legs, "heavy"',
  purpose_tag: 'strength',
  duration: { weeks: 4 },
  schedule: {
    pattern: 'daily',
    sessions: [
      {
        key: 'legs',
        name: 'Legs',
        slots: [{ key: 'quads', label: 'Quads', tags: ['quads'], default: ids.squat }],
      },
    ],
  },
});

function log(date: string, over: Record<string, unknown> = {}) {
  return t.call('POST', '/api/logs', {
    id: newId(),
    block_id: ids.block,
    date,
    session_key: 'legs',
    slot_key: 'quads',
    status: 'done',
    payload: {
      sets: [
        { set_type: 'warmup', weight_kg: 60, reps: 10 },
        { set_type: 'working', weight_kg: 100, reps: 5 },
        { set_type: 'working', weight_kg: 100, reps: 5 },
      ],
    },
    logged_at: at(date, '18:00').toISOString(),
    ...over,
  });
}

beforeEach(async () => {
  t = await signedInApp(at('2026-11-23'));
  ids = {
    squat: await item('Back Squat', ['quads'], ['quadriceps']),
    press: await item('Leg Press', ['quads'], ['quadriceps', 'glutes']),
    block: '',
  };
  const res = await t.call('POST', '/api/blocks', { definition: workout() });
  ids.block = res.json().id;
  await t.call('POST', `/api/blocks/${ids.block}/activate`, { start_date: '2026-11-23' });
  expect((await log('2026-11-23')).statusCode).toBe(201);
  t.setNow(at('2026-11-24'));
  expect(
    (await log('2026-11-24', { status: 'swapped', actual_item_id: ids.press })).statusCode,
  ).toBe(201);
  t.setNow(at('2026-11-26'));
  await t.call('GET', '/api/today'); // closes the 25th as missed
});

afterEach(async () => {
  await t.close();
});

describe('analysis (SPEC §9)', () => {
  it('computes adherence, sets, volume, PRs and swaps over the range', async () => {
    const res = await t.call('GET', '/api/analysis?from=2026-11-01&to=2026-11-26');
    expect(res.statusCode, res.body).toBe(200);
    const a = analysisResponseSchema.parse(res.json());
    expect(a.adherence).toEqual([
      expect.objectContaining({ week: '2026-11-23', planned: 3, done: 2, missed: 1 }),
    ]);
    expect(a.weeklySets).toEqual([
      { week: '2026-11-23', key: 'glutes', value: 2 },
      { week: '2026-11-23', key: 'quadriceps', value: 4 },
    ]);
    expect(a.volume.byExercise.find((v) => v.key === ids.squat)!.value).toBe(1000);
    expect(a.prs.find((p) => p.itemId === ids.squat)!.heaviest).toEqual({
      kg: 100,
      reps: 5,
      date: '2026-11-23',
    });
    expect(a.swaps.pairs[0]).toMatchObject({ slotLabel: 'Quads', count: 1 });
    expect(a.items[ids.press]!.name).toBe('Leg Press');
    expect(a.purposeTags).toEqual(['strength']);
  });

  it('filters by purpose tag and shows pauses as bands', async () => {
    await t.call('POST', `/api/blocks/${ids.block}/pause`, { start_date: '2026-11-26' });
    const a = analysisResponseSchema.parse(
      (
        await t.call('GET', '/api/analysis?from=2026-11-01&to=2026-11-30&purpose_tag=strength')
      ).json(),
    );
    expect(a.pauses).toEqual([{ blockId: ids.block, start: '2026-11-26', end: '2026-11-30' }]);
    const none = analysisResponseSchema.parse(
      (await t.call('GET', '/api/analysis?purpose_tag=cut')).json(),
    );
    expect(none.blocks).toEqual([]);
    expect(none.adherence).toEqual([]);
  });

  it('gives exercise history and block comparison', async () => {
    const h = exerciseHistoryResponseSchema.parse(
      (await t.call('GET', `/api/analysis/exercises/${ids.squat}`)).json(),
    );
    expect(h.points).toEqual([
      expect.objectContaining({ date: '2026-11-23', weightKg: 100, reps: 5, sets: 2 }),
    ]);
    const c = comparisonResponseSchema.parse(
      (await t.call('GET', `/api/analysis/compare?block_ids=${ids.block}`)).json(),
    );
    expect(c.blocks[0]).toMatchObject({ planned: 3, missed: 1, swaps: 1, volumeKg: 2000 });
  });

  it('refuses a backwards range', async () => {
    const res = await t.call('GET', '/api/analysis?from=2026-11-20&to=2026-11-01');
    expect(res.statusCode).toBe(400);
  });
});

describe('export (acceptance 16)', () => {
  it('builds a ZIP of CSVs and block JSON that downloads once', async () => {
    const res = await t.call('POST', '/api/exports', {});
    expect(res.statusCode, res.body).toBe(201);
    const { id, filename } = res.json() as { id: string; filename: string };
    expect(filename).toMatch(/^replan-export-2026-11-26-10-00\.zip$/);
    expect(t.db.select().from(events).where(eq(events.type, 'export.created')).all()).toHaveLength(
      1,
    );

    const dl = await t.call('GET', `/api/exports/${id}`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/zip');
    expect(dl.headers['content-disposition']).toContain(filename);
    const files = unzipSync(new Uint8Array(dl.rawPayload));
    const names = Object.keys(files);
    for (const f of [
      'slot_logs.csv',
      'slot_logs_history.csv',
      'sets.csv',
      'events.csv',
      'blocks.csv',
    ]) {
      expect(names).toContain(f);
    }
    expect(names).not.toContain('credentials.csv');
    expect(names).not.toContain('sessions.csv');
    expect(names.some((n) => /^blocks\/legs-heavy-v1\.json$/.test(n))).toBe(true);

    const text = (n: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(files[n]);
    const sets = text('sets.csv');
    expect(sets.charCodeAt(0)).toBe(0xfeff); // BOM for Excel
    const rows = parseCsv(sets.slice(1)).filter((r) => r.length > 1);
    const header = rows[0]!;
    expect(header.slice(0, 4)).toEqual(['log_id', 'block_id', 'block_name', 'date']);
    // One row per set: 3 on the 23rd and 3 on the 24th.
    expect(rows).toHaveLength(7);
    const col = (r: string[], c: string) => r[header.indexOf(c)];
    expect(col(rows[1]!, 'date')).toBe('2026-11-23');
    expect(col(rows[1]!, 'block_name')).toBe('Legs, "heavy"');
    expect(rows.slice(1).map((r) => col(r, 'set_type'))).toEqual([
      'warmup',
      'working',
      'working',
      'warmup',
      'working',
      'working',
    ]);
    // Latest versions only; missed rows stay out of sets but are in slot_logs.
    const logs = parseCsv(text('slot_logs.csv').slice(1)).filter((r) => r.length > 1);
    expect(logs).toHaveLength(4);
    expect(logs[0]).toContain('logged_at');
    expect(logs.slice(1).some((r) => r.includes('missed'))).toBe(true);

    const again = await t.call('GET', `/api/exports/${id}`);
    expect(again.statusCode).toBe(404);
  });

  it('includes photos only when asked', async () => {
    const res = await t.call('POST', '/api/exports', { include_photos: true });
    expect(res.json().filename).toMatch(/-photos\.zip$/);
    const files = unzipSync(
      new Uint8Array((await t.call('GET', `/api/exports/${res.json().id}`)).rawPayload),
    );
    expect(new TextDecoder().decode(files['README.txt'])).toContain('photos/ has 0 photos');
    expect(t.db.select().from(libraryItems).all().length).toBeGreaterThan(0);
  });
});
