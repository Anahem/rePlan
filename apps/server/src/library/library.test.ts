import {
  libraryItemSchema,
  libraryListResponseSchema,
  mapSeedExercise,
  newId,
  type SeedExercise,
} from '@replan/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/index.js';
import { randomToken, sha256 } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import { openDb, type Db } from '../db/index.js';
import { events, libraryItems, sessions } from '../db/schema.js';
import { seedExercises } from './service.js';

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
      kind: 'exercise',
      name: '  Bulgarian   Split Squat ',
      tags: ['Quadriceps', 'single leg', 'quadriceps'],
      aliases: ['BSS', 'bss', 'Bulgarian split squat'],
      data: { per_side: true, primary_muscles: ['quadriceps'] },
    });
    expect(item).toMatchObject({
      name: 'Bulgarian Split Squat',
      tags: ['quadriceps', 'single-leg'],
      aliases: ['BSS'],
      source: 'user',
      data: {
        schema_version: 1,
        log_type: 'weight_reps',
        per_side: true,
        movement_pattern: null,
      },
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
      kind: 'exercise',
      name: 'Odd',
      data: { log_type: 'kilos' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'bad_request', issues: [{ path: 'data.log_type' }] });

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
    const body = { id, kind: 'staple', name: 'Protein shake', data: { unit: 'scoop' } };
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
    await create({ kind: 'exercise', name: 'Push-Up', aliases: ['Press up'] });
    for (const name of ['push up', 'PRESS-UP']) {
      const res = await call('POST', '/api/library', { kind: 'exercise', name });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('name_taken');
    }
    // Another kind may reuse it.
    await create({ kind: 'staple', name: 'Push-Up' });
  });

  it('lists with search, kind, tag and archive filters', async () => {
    const squat = await create({
      kind: 'exercise',
      name: 'Barbell Squat',
      tags: ['quadriceps', 'barbell'],
    });
    await create({ kind: 'exercise', name: 'Goblet Squat', tags: ['quadriceps', 'dumbbell'] });
    await create({
      kind: 'exercise',
      name: 'Bench Press',
      tags: ['chest', 'barbell'],
      aliases: ['Flat bench'],
    });
    await create({ kind: 'product', name: 'Squat cream', tags: [] });

    const list = async (qs: string) =>
      libraryListResponseSchema.parse((await call('GET', `/api/library?${qs}`)).json());

    expect((await list('kind=exercise')).total).toBe(3);
    expect((await list('kind=exercise&q=squat')).items.map((i) => i.name)).toEqual([
      'Barbell Squat',
      'Goblet Squat',
    ]);
    expect((await list('q=flat')).items.map((i) => i.name)).toEqual(['Bench Press']);
    expect((await list('tags=barbell,quadriceps')).items.map((i) => i.name)).toEqual([
      'Barbell Squat',
    ]);
    expect((await list('q=barbell squat')).items[0]!.id).toBe(squat.id);

    await call('POST', `/api/library/${squat.id}/archive`);
    expect((await list('kind=exercise')).total).toBe(2);
    expect((await list('archived=only')).items.map((i) => i.name)).toEqual(['Barbell Squat']);
    expect((await list('archived=include&kind=exercise')).total).toBe(3);

    const tags = (await call('GET', '/api/library/tags?kind=exercise')).json();
    expect(tags[0]).toEqual({ tag: 'barbell', count: 1 });
  });

  it('edits items and records what changed', async () => {
    const item = await create({ kind: 'exercise', name: 'Row', tags: ['back'] });
    const res = await call('PATCH', `/api/library/${item.id}`, {
      name: 'Seated Cable Row',
      tags: ['Middle Back'],
      data: { movement_pattern: 'horizontal_pull' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      name: 'Seated Cable Row',
      tags: ['middle-back'],
      data: { movement_pattern: 'horizontal_pull', log_type: 'weight_reps' },
    });
    const last = db.select().from(events).all().at(-1)!;
    expect(last.type).toBe('library.item_updated');
    expect(last.payload).toEqual({
      changes: {
        name: { from: 'Row', to: 'Seated Cable Row' },
        tags: { from: ['back'], to: ['middle-back'] },
        'data.movement_pattern': { from: null, to: 'horizontal_pull' },
      },
    });
    // No-op edits write nothing.
    await call('PATCH', `/api/library/${item.id}`, { name: 'Seated Cable Row' });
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
      kind: 'exercise',
      name: 'Bulgarian Split Squat',
      aliases: ['BSS'],
    });
    const dupe = await create({
      kind: 'exercise',
      name: 'Rear-foot elevated split squat',
      aliases: ['RFESS'],
    });
    const older = await create({ kind: 'exercise', name: 'RFE squat' });
    await call('POST', '/api/library/merge', { sourceId: older.id, targetId: dupe.id });

    const res = await call('POST', '/api/library/merge', { sourceId: dupe.id, targetId: keep.id });
    expect(res.statusCode).toBe(200);
    expect(res.json().aliases).toEqual([
      'BSS',
      'Rear-foot elevated split squat',
      'RFESS',
      'RFE squat',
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

  it('refuses merging across kinds or into itself', async () => {
    const a = await create({ kind: 'exercise', name: 'A' });
    const b = await create({ kind: 'product', name: 'B' });
    expect(
      (await call('POST', '/api/library/merge', { sourceId: a.id, targetId: b.id })).json().error,
    ).toBe('kind_mismatch');
    expect(
      (await call('POST', '/api/library/merge', { sourceId: a.id, targetId: a.id })).json().error,
    ).toBe('same_item');
  });
});

const seedEntry = (over: Partial<SeedExercise> = {}): SeedExercise => ({
  id: 'Barbell_Squat',
  name: 'Barbell Squat',
  force: 'push',
  level: 'beginner',
  mechanic: 'compound',
  equipment: 'barbell',
  primaryMuscles: ['quadriceps'],
  secondaryMuscles: ['glutes', 'hamstrings'],
  category: 'strength',
  instructions: [],
  images: [],
  ...over,
});

describe('exercise seed', () => {
  const ctx = { tz: 'Europe/London', now: NOW, sourceRef: 'test@1' };

  it('inserts, then re-runs idempotently', () => {
    const entries = [
      seedEntry(),
      seedEntry({ id: 'Plank', name: 'Plank', equipment: 'body only' }),
    ].map(mapSeedExercise);
    expect(seedExercises(db, entries, ctx)).toMatchObject({ created: 2, updated: 0, unchanged: 0 });
    expect(seedExercises(db, entries, ctx)).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    const rows = db.select().from(libraryItems).all();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.name === 'Plank')).toMatchObject({
      source: 'seed',
      data: { seed_id: 'Plank', log_type: 'timed', movement_pattern: 'core' },
    });
    const seeded = db
      .select()
      .from(events)
      .all()
      .filter((e) => e.type === 'library.seeded');
    expect(seeded).toHaveLength(2);
    expect(seeded[0]!.payload).toMatchObject({ source: 'test@1', created: 2 });
  });

  it('updates seeded values but never fields the user edited', async () => {
    seedExercises(db, [mapSeedExercise(seedEntry())], ctx);
    const row = db.select().from(libraryItems).get()!;
    await call('PATCH', `/api/library/${row.id}`, {
      name: 'Back Squat',
      data: { movement_pattern: 'hinge' },
    });

    const changed = seedEntry({
      name: 'Barbell Full Squat',
      equipment: 'other',
      secondaryMuscles: ['glutes'],
    });
    expect(seedExercises(db, [mapSeedExercise(changed)], ctx)).toMatchObject({ updated: 1 });
    const after = db.select().from(libraryItems).get()!;
    expect(after.name).toBe('Back Squat');
    expect(after.data).toMatchObject({
      movement_pattern: 'hinge',
      equipment: 'other',
      secondary_muscles: ['glutes'],
      edited_fields: ['movement_pattern', 'name'],
    });
  });

  it('links a user item with the same name instead of duplicating it', async () => {
    const mine = await create({ kind: 'exercise', name: 'barbell squat', tags: ['legs'] });
    expect(seedExercises(db, [mapSeedExercise(seedEntry())], ctx)).toMatchObject({
      created: 0,
      linked: 1,
    });
    const row = db.select().from(libraryItems).get()!;
    expect(row).toMatchObject({ id: mine.id, name: 'barbell squat', tags: ['legs'] });
    expect(row.data).toMatchObject({ seed_id: 'Barbell_Squat' });
    // Next run treats it as seeded but keeps all of the user's values.
    expect(seedExercises(db, [mapSeedExercise(seedEntry())], ctx)).toMatchObject({ unchanged: 1 });
  });

  it('skips seeded items that were merged away', async () => {
    seedExercises(db, [mapSeedExercise(seedEntry())], ctx);
    const seeded = db.select().from(libraryItems).get()!;
    const keep = await create({ kind: 'exercise', name: 'Back Squat' });
    await call('POST', '/api/library/merge', { sourceId: seeded.id, targetId: keep.id });
    expect(seedExercises(db, [mapSeedExercise(seedEntry())], ctx)).toMatchObject({
      skipped: 1,
      created: 0,
    });
  });
});
