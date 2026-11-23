import { metricSchema, newId } from '@replan/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events, metricEntries } from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`).toISOString();

beforeEach(async () => {
  t = await signedInApp(new Date('2026-11-23T10:00:00Z'));
});
afterEach(() => t.close());

const metric = async (body: Record<string, unknown>) => {
  const res = await t.call('POST', '/api/metrics', body);
  expect(res.statusCode, res.body).toBe(201);
  return metricSchema.parse(res.json());
};
const entry = (body: Record<string, unknown>) =>
  t.call('POST', '/api/metric-entries', { id: newId(), logged_at: at('2026-11-23'), ...body });

describe('metric definitions (SPEC §8)', () => {
  it('creates number, scale and text metrics; names are unique; scales need min < max', async () => {
    const weight = await metric({ name: 'Weight', unit: 'kg', value_kind: 'number' });
    expect(weight).toMatchObject({ unit: 'kg', reminder: { type: 'none' }, latest: null });
    await metric({
      name: 'Hair quality',
      value_kind: 'scale',
      scale_min: 1,
      scale_max: 5,
      reminder: { type: 'weekly', weekday: 'sun', time: '09:00' },
    });
    await metric({ name: 'Mood note', value_kind: 'text' });
    expect(
      (await t.call('POST', '/api/metrics', { name: ' weight ', value_kind: 'number' })).statusCode,
    ).toBe(409);
    const bad = await t.call('POST', '/api/metrics', {
      name: 'Bad',
      value_kind: 'scale',
      scale_min: 5,
      scale_max: 1,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().issues[0].path).toBe('scale_max');
    const list = (await t.call('GET', '/api/metrics')).json() as { name: string }[];
    expect(list.map((m) => m.name)).toEqual(['Hair quality', 'Mood note', 'Weight']);
  });

  it('edits keep the kind; archive hides it from new entries and restores', async () => {
    const m = await metric({ name: 'Body fat', unit: '%', value_kind: 'number' });
    const edit = await t.call('PATCH', `/api/metrics/${m.id}`, {
      unit: 'percent',
      reminder: { type: 'daily', time: '07:30' },
    });
    expect(edit.json()).toMatchObject({
      unit: 'percent',
      reminder: { type: 'daily', time: '07:30' },
    });
    expect((await t.call('PATCH', `/api/metrics/${m.id}`, { value_kind: 'text' })).statusCode).toBe(
      400,
    );
    await t.call('POST', `/api/metrics/${m.id}/archive`);
    expect((await entry({ metric_id: m.id, value_num: 20 })).statusCode).toBe(409);
    await t.call('POST', `/api/metrics/${m.id}/restore`);
    expect((await entry({ metric_id: m.id, value_num: 20 })).statusCode).toBe(201);
    const types = t.db
      .select()
      .from(events)
      .all()
      .map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining([
        'metric.created',
        'metric.updated',
        'metric.archived',
        'metric.restored',
        'metric.logged',
      ]),
    );
  });
});

describe('metric entries (versioned like logs)', () => {
  it('checks values by kind', async () => {
    const scale = await metric({ name: 'Hair', value_kind: 'scale', scale_min: 1, scale_max: 5 });
    const text = await metric({ name: 'Note', value_kind: 'text' });
    expect((await entry({ metric_id: scale.id, value_num: 6 })).statusCode).toBe(400);
    expect((await entry({ metric_id: scale.id, value_num: 2.5 })).statusCode).toBe(400);
    expect((await entry({ metric_id: scale.id, value_num: 4 })).statusCode).toBe(201);
    expect((await entry({ metric_id: text.id, value_text: '' })).statusCode).toBe(400);
    expect((await entry({ metric_id: text.id, value_text: 'Shinier' })).statusCode).toBe(201);
  });

  it('edits and removals are new versions; the same id twice is saved once', async () => {
    const m = await metric({ name: 'Weight', unit: 'kg', value_kind: 'number' });
    const id = newId();
    const first = await t.call('POST', '/api/metric-entries', {
      id,
      metric_id: m.id,
      value_num: 72.4,
      logged_at: at('2026-11-22'),
    });
    expect(first.statusCode).toBe(201);
    const dup = await t.call('POST', '/api/metric-entries', {
      id,
      metric_id: m.id,
      value_num: 99,
      logged_at: at('2026-11-22'),
    });
    expect(dup.statusCode).toBe(200);
    expect(dup.json().valueNum).toBe(72.4);

    const fixed = await entry({ metric_id: m.id, value_num: 72.1, supersedes_id: id });
    expect(fixed.json()).toMatchObject({ version: 2, supersedesId: id, valueNum: 72.1 });
    await entry({ metric_id: m.id, value_num: 71.9, logged_at: at('2026-11-23') });
    let list = (await t.call('GET', `/api/metrics/${m.id}/entries`)).json() as {
      valueNum: number;
    }[];
    expect(list.map((e) => e.valueNum)).toEqual([71.9, 72.1]);
    expect((await t.call('GET', `/api/metrics/${m.id}`)).json()).toMatchObject({
      entryCount: 2,
      latest: { valueNum: 71.9 },
    });

    const del = await t.call('POST', `/api/metric-entries/${fixed.json().id}/delete`, {
      id: newId(),
      logged_at: at('2026-11-23', '11:00'),
    });
    expect(del.json()).toMatchObject({ deleted: true, version: 3 });
    list = (await t.call('GET', `/api/metrics/${m.id}/entries`)).json();
    expect(list.map((e) => e.valueNum)).toEqual([71.9]);
    expect(t.db.select().from(metricEntries).all()).toHaveLength(4);
  });
});
