import { libraryItemSchema, libraryListResponseSchema, newId } from '@replan/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/index.js';
import { randomToken, sha256 } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { openDb, type Db } from '../db/index.js';
import { events, libraryItems, sessions } from '../db/schema.js';

let app: FastifyInstance;
let db: Db;
let cookie: string;
const NOW = new Date('2026-11-23T10:00:00Z');

beforeEach(async () => {
  db = openDb(':memory:');
  app = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'silent', SETUP_TOKEN: 'x' }),
    db,
    now: () => NOW,
  });
  // A signed-in session, made directly (auth is tested in auth.test.ts).
  const token = randomToken();
  db.insert(sessions)
    .values({
      id: newId(),
      tokenHash: sha256(token),
      method: 'passkey',
      createdAt: NOW.toISOString(),
      lastSeenAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
    })
    .run();
  cookie = `${SESSION_COOKIE}=${app.signCookie(token)}`;
});

afterEach(async () => {
  await app.close();
  db.$client.close();
});

function call(method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) {
  return app.inject({
    method,
    url,
    payload: body as object | undefined,
    headers: { cookie, 'x-timezone': 'Asia/Kolkata' },
  });
}

async function create(body: Record<string, unknown>) {
  const res = await call('POST', '/api/library', body);
  expect(res.statusCode, res.body).toBe(201);
  return libraryItemSchema.parse(res.json());
}

const eventTypes = () =>
  db
    .select()
    .from(events)
    .all()
    .map((e) => e.type);

describe('library API', () => {
  it('needs a session', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/library' });
    expect(res.statusCode).toBe(401);
  });

  it('creates items with normalised tags and defaulted data, and logs the event', async () => {
    const item = await create({
      kind: 'product',
      name: '  CeraVe   Hydrating Cleanser ',
      tags: ['Cleanser', 'low ph', 'cleanser'],
      aliases: ['CHC', 'chc', 'CeraVe hydrating cleanser'],
      data: { brand: 'CeraVe' },
    });
    expect(item).toMatchObject({
      name: 'CeraVe Hydrating Cleanser',
      tags: ['cleanser', 'low-ph'],
      aliases: ['CHC'],
      source: 'user',
      data: { schema_version: 1, brand: 'CeraVe', notes: null },
    });
    const [event] = db.select().from(events).all();
    expect(event).toMatchObject({
      type: 'library.item_created',
      entityId: item.id,
      tz: 'Asia/Kolkata',
      at: NOW.toISOString(),
    });
  });

  it('validates data per kind with field paths', async () => {
    const res = await call('POST', '/api/library', {
      kind: 'product',
      name: 'Odd',
      data: { brand: 5 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'bad_request', issues: [{ path: 'data.brand' }] });

    const product = await create({
      kind: 'product',
      name: 'Gel Cleanser',
      tags: ['cleanser'],
      data: { brand: 'Acme', seed_id: 'sneaky' },
    });
    expect(product.data).toEqual({ schema_version: 1, brand: 'Acme', notes: null });
  });

  it('treats the client id as an idempotency key', async () => {
    const id = newId();
    const body = { id, kind: 'product', name: 'Mineral SPF 50', data: { brand: 'Acme' } };
    expect((await call('POST', '/api/library', body)).statusCode).toBe(201);
    const again = await call('POST', '/api/library', body);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(id);
    expect(db.select().from(libraryItems).all()).toHaveLength(1);
    expect(eventTypes()).toEqual(['library.item_created']);

    const clash = await call('POST', '/api/library', { ...body, name: 'Other' });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toBe('id_conflict');
  });

  it('refuses a name or alias already used by another item of the same kind', async () => {
    await create({ kind: 'product', name: 'Gel-Cream', aliases: ['Gel moisturiser'] });
    for (const name of ['gel cream', 'GEL-MOISTURISER']) {
      const res = await call('POST', '/api/library', { kind: 'product', name });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('name_taken');
    }
  });

  it('lists with search, kind, tag and archive filters', async () => {
    const serum = await create({
      kind: 'product',
      name: 'Niacinamide Serum',
      tags: ['serum', 'niacinamide'],
    });
    await create({ kind: 'product', name: 'Vitamin C Serum', tags: ['serum', 'vitamin-c'] });
    await create({
      kind: 'product',
      name: 'Barrier Cream',
      tags: ['moisturiser', 'niacinamide'],
      aliases: ['Night cream'],
    });

    const list = async (qs: string) =>
      libraryListResponseSchema.parse((await call('GET', `/api/library?${qs}`)).json());

    expect((await list('kind=product')).total).toBe(3);
    expect((await list('kind=product&q=serum')).items.map((i) => i.name)).toEqual([
      'Niacinamide Serum',
      'Vitamin C Serum',
    ]);
    expect((await list('q=night')).items.map((i) => i.name)).toEqual(['Barrier Cream']);
    expect((await list('tags=niacinamide,serum')).items.map((i) => i.name)).toEqual([
      'Niacinamide Serum',
    ]);
    expect((await list('q=niacinamide serum')).items[0]!.id).toBe(serum.id);

    await call('POST', `/api/library/${serum.id}/archive`);
    expect((await list('kind=product')).total).toBe(2);
    expect((await list('archived=only')).items.map((i) => i.name)).toEqual(['Niacinamide Serum']);
    expect((await list('archived=include&kind=product')).total).toBe(3);

    const tags = (await call('GET', '/api/library/tags?kind=product')).json();
    expect(tags[0]).toEqual({ tag: 'moisturiser', count: 1 });
  });

  it('edits items and records what changed', async () => {
    const item = await create({ kind: 'product', name: 'Toner', tags: ['toner'] });
    const res = await call('PATCH', `/api/library/${item.id}`, {
      name: 'Glycolic Toner',
      tags: ['Toner', 'AHA'],
      data: { brand: 'Acme' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Glycolic Toner',
      tags: ['aha', 'toner'],
      data: { brand: 'Acme', notes: null },
    });
    const last = db.select().from(events).all().at(-1)!;
    expect(last.type).toBe('library.item_updated');
    expect(last.payload).toEqual({
      changes: {
        name: { from: 'Toner', to: 'Glycolic Toner' },
        tags: { from: ['toner'], to: ['aha', 'toner'] },
        'data.brand': { from: null, to: 'Acme' },
      },
    });
    // No-op edits write nothing.
    await call('PATCH', `/api/library/${item.id}`, { name: 'Glycolic Toner' });
    expect(eventTypes().filter((t) => t === 'library.item_updated')).toHaveLength(1);
  });

  it('archives and restores idempotently', async () => {
    const item = await create({ kind: 'product', name: 'Retinal 0.1%' });
    const archived = (await call('POST', `/api/library/${item.id}/archive`)).json();
    expect(archived.archivedAt).toBe(NOW.toISOString());
    await call('POST', `/api/library/${item.id}/archive`);
    const restored = (await call('POST', `/api/library/${item.id}/unarchive`)).json();
    expect(restored.archivedAt).toBeNull();
    expect(eventTypes()).toEqual([
      'library.item_created',
      'library.item_archived',
      'library.item_unarchived',
    ]);
    expect((await call('POST', `/api/library/nope/archive`)).statusCode).toBe(404);
  });

  it('merges a duplicate into the item that stays', async () => {
    const keep = await create({
      kind: 'product',
      name: 'CeraVe Hydrating Cleanser',
      aliases: ['CHC'],
    });
    const dupe = await create({
      kind: 'product',
      name: 'Hydrating facial cleanser',
      aliases: ['HFC'],
    });
    const older = await create({ kind: 'product', name: 'Hydrating wash' });
    await call('POST', '/api/library/merge', { sourceId: older.id, targetId: dupe.id });

    const res = await call('POST', '/api/library/merge', { sourceId: dupe.id, targetId: keep.id });
    expect(res.statusCode).toBe(200);
    expect(res.json().aliases).toEqual([
      'CHC',
      'Hydrating facial cleanser',
      'HFC',
      'Hydrating wash',
    ]);

    const source = (await call('GET', `/api/library/${dupe.id}`)).json();
    expect(source).toMatchObject({ mergedIntoId: keep.id, archivedAt: NOW.toISOString() });
    // Chains collapse onto the survivor.
    expect((await call('GET', `/api/library/${older.id}`)).json().mergedIntoId).toBe(keep.id);
    // Merged items are gone from lists and can't be edited or merged again.
    const list = (await call('GET', '/api/library?archived=include')).json();
    expect(list.items.map((i: { id: string }) => i.id)).toEqual([keep.id]);
    expect((await call('PATCH', `/api/library/${dupe.id}`, { name: 'x' })).statusCode).toBe(409);
    expect(eventTypes().filter((t) => t === 'library.items_merged')).toHaveLength(2);
  });

  it('refuses merging into itself', async () => {
    const a = await create({ kind: 'product', name: 'A' });
    expect(
      (await call('POST', '/api/library/merge', { sourceId: a.id, targetId: a.id })).json().error,
    ).toBe('same_item');
  });
});
