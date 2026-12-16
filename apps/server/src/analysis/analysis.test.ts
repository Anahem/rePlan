import {
  analysisResponseSchema,
  comparisonResponseSchema,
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
let ids: Record<'gel' | 'balm' | 'block', string>;
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`);

async function item(name: string, tags: string[]) {
  const res = await t.call('POST', '/api/library', { kind: 'product', name, tags });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

const routine = (): BlockDefinitionInput => ({
  schema_version: 1,
  kind: 'skincare',
  name: 'PM, "gentle"',
  purpose_tag: 'barrier repair',
  duration: { weeks: 4 },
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

function log(date: string, over: Record<string, unknown> = {}) {
  return t.call('POST', '/api/logs', {
    id: newId(),
    block_id: ids.block,
    date,
    session_key: 'pm',
    slot_key: 'cleanse',
    status: 'done',
    payload: { notes: 'Calm, "no sting"' },
    logged_at: at(date, '18:00').toISOString(),
    ...over,
  });
}

beforeEach(async () => {
  t = await signedInApp(at('2026-11-23'));
  ids = {
    gel: await item('Gel Cleanser', ['cleanser']),
    balm: await item('Balm Cleanser', ['cleanser']),
    block: '',
  };
  const res = await t.call('POST', '/api/blocks', { definition: routine() });
  ids.block = res.json().id;
  await t.call('POST', `/api/blocks/${ids.block}/activate`, { start_date: '2026-11-23' });
  expect((await log('2026-11-23')).statusCode).toBe(201);
  t.setNow(at('2026-11-24'));
  expect(
    (await log('2026-11-24', { status: 'swapped', actual_item_id: ids.balm })).statusCode,
  ).toBe(201);
  t.setNow(at('2026-11-26'));
  await t.call('GET', '/api/today'); // closes the 25th as missed
});

afterEach(async () => {
  await t.close();
});

describe('analysis (SPEC §9)', () => {
  it('computes adherence, swaps and product use over the range', async () => {
    const res = await t.call('GET', '/api/analysis?from=2026-11-01&to=2026-11-26');
    expect(res.statusCode, res.body).toBe(200);
    const a = analysisResponseSchema.parse(res.json());
    expect(a.adherence).toEqual([
      expect.objectContaining({ week: '2026-11-23', planned: 3, done: 2, missed: 1 }),
    ]);
    expect(a.swaps.pairs[0]).toMatchObject({ slotLabel: 'Cleanse', count: 1 });
    expect(a.skincare.usage).toEqual([
      { itemId: ids.gel, count: 1 },
      { itemId: ids.balm, count: 1 },
    ]);
    expect(a.skincare.streaks[0]).toMatchObject({ sessionName: 'PM', current: 0, best: 2 });
    expect(a.items[ids.balm]!.name).toBe('Balm Cleanser');
    expect(a.purposeTags).toEqual(['barrier repair']);
  });

  it('filters by purpose tag and shows pauses as bands', async () => {
    await t.call('POST', `/api/blocks/${ids.block}/pause`, { start_date: '2026-11-26' });
    const a = analysisResponseSchema.parse(
      (
        await t.call(
          'GET',
          '/api/analysis?from=2026-11-01&to=2026-11-30&purpose_tag=barrier%20repair',
        )
      ).json(),
    );
    expect(a.pauses).toEqual([{ blockId: ids.block, start: '2026-11-26', end: '2026-11-30' }]);
    const none = analysisResponseSchema.parse(
      (await t.call('GET', '/api/analysis?purpose_tag=cut')).json(),
    );
    expect(none.blocks).toEqual([]);
    expect(none.adherence).toEqual([]);
  });

  it('compares blocks', async () => {
    const c = comparisonResponseSchema.parse(
      (await t.call('GET', `/api/analysis/compare?block_ids=${ids.block}`)).json(),
    );
    expect(c.blocks[0]).toMatchObject({ planned: 3, missed: 1, swaps: 1 });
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
    for (const f of ['slot_logs.csv', 'slot_logs_history.csv', 'events.csv', 'blocks.csv']) {
      expect(names).toContain(f);
    }
    expect(names).not.toContain('credentials.csv');
    expect(names).not.toContain('sessions.csv');
    expect(names.some((n) => /^blocks\/pm-gentle-v1\.json$/.test(n))).toBe(true);
    expect(names).not.toContain('sets.csv');

    const text = (n: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(files[n]);
    const logsCsv = text('slot_logs.csv');
    expect(logsCsv.charCodeAt(0)).toBe(0xfeff); // BOM for Excel
    // Latest versions only, missed rows included; notes get their own column.
    const logs = parseCsv(logsCsv.slice(1)).filter((r) => r.length > 1);
    expect(logs).toHaveLength(4);
    expect(logs[0]).toContain('logged_at');
    const notes = logs[0]!.indexOf('notes');
    expect(logs[1]![notes]).toBe('Calm, "no sting"');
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
