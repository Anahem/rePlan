import fs from 'node:fs';
import path from 'node:path';
import {
  newId,
  postSchema,
  timelineResponseSchema,
  type BlockDefinitionInput,
} from '@replan/shared';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events, photos } from '../db/schema.js';
import { signedInApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
let product: string;
const at = (date: string, time = '10:00') => new Date(`${date}T${time}:00Z`); // London = UTC in Nov

const skincare = (name = 'Skin'): BlockDefinitionInput => ({
  schema_version: 1,
  kind: 'skincare',
  name,
  duration: { open_ended: true },
  schedule: {
    pattern: 'daily',
    sessions: [
      {
        key: 'pm',
        name: 'PM',
        slots: [{ key: 'cleanse', label: 'Cleanse', tags: ['cleanser'], default: product }],
      },
    ],
  },
});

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

/** A JPEG with camera and GPS EXIF, like one straight off a phone. */
async function phoneJpeg(width = 3000, height = 2000) {
  return sharp({ create: { width, height, channels: 3, background: '#7a8' } })
    .jpeg()
    .withExif({
      IFD0: { Make: 'TestCam', Model: 'X1' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 1234/100' },
    })
    .toBuffer();
}

const post = (body: Record<string, unknown>) =>
  t.call('POST', '/api/posts', { id: newId(), ...body });
const eventTypes = () =>
  t.db
    .select()
    .from(events)
    .all()
    .map((e) => e.type);

beforeEach(async () => {
  t = await signedInApp(at('2026-11-23'));
  const res = await t.call('POST', '/api/library', {
    kind: 'product',
    name: 'Gel Cleanser',
    tags: ['cleanser'],
  });
  product = res.json().id as string;
});
afterEach(() => t.close());

describe('journal posts (SPEC §8)', () => {
  it('needs text or a photo; is idempotent by id; edits keep the old text in an event', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-20');
    expect((await post({ block_id: blockId, date: '2026-11-23' })).statusCode).toBe(400);

    const id = newId();
    const first = await t.call('POST', '/api/posts', {
      id,
      block_id: blockId,
      date: '2026-11-23',
      text: '  Skin calmer today  ',
    });
    expect(first.statusCode, first.body).toBe(201);
    const p = postSchema.parse(first.json());
    expect(p).toMatchObject({ text: 'Skin calmer today', blockName: 'Skin', kind: 'skincare' });
    const again = await t.call('POST', '/api/posts', {
      id,
      block_id: blockId,
      date: '2026-11-23',
      text: 'other',
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().text).toBe('Skin calmer today');

    const edit = await t.call('PATCH', `/api/posts/${id}`, { text: 'Calmer, less red' });
    expect(edit.json().text).toBe('Calmer, less red');
    const edited = t.db
      .select()
      .from(events)
      .all()
      .find((e) => e.type === 'journal.edited');
    expect(edited?.payload).toMatchObject({
      old_text: 'Skin calmer today',
      text: 'Calmer, less red',
    });
    expect(eventTypes()).toContain('journal.posted');
  });

  it('acceptance 14: an archived block takes posts inside its range only', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-10');
    t.setNow(at('2026-11-20'));
    expect((await t.call('POST', `/api/blocks/${blockId}/archive`)).statusCode).toBe(200);
    t.setNow(at('2026-11-23'));
    // Archived on the 20th: range is 10th to 20th.
    const inside = await post({ block_id: blockId, date: '2026-11-15', text: 'Week 1 photo' });
    expect(inside.statusCode, inside.body).toBe(201);
    for (const date of ['2026-11-09', '2026-11-21']) {
      const outside = await post({ block_id: blockId, date, text: 'x' });
      expect(outside.statusCode).toBe(409);
      expect(outside.json().error).toBe('outside_block');
    }
    // A draft never ran, so it takes none; future dates are refused too.
    const draft = await t.call('POST', '/api/blocks', { definition: skincare('Draft') });
    expect(
      (await post({ block_id: draft.json().id, date: '2026-11-23', text: 'x' })).statusCode,
    ).toBe(409);
    const active = await activeBlock(skincare('New'));
    expect((await post({ block_id: active, date: '2026-11-24', text: 'x' })).statusCode).toBe(409);
  });
});

describe('photos (SPEC §8 pipeline)', () => {
  it('acceptance 13: the stored file has no metadata; coordinates are rounded to 2 dp', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-20');
    const photoId = newId();
    const res = await post({
      block_id: blockId,
      date: '2026-11-23',
      photos: [
        {
          id: photoId,
          taken_at: '2026-11-23T08:15:00Z',
          lat: 51.507351,
          lng: -0.127758,
          camera: 'TestCam X1',
          original_width: 3000,
          original_height: 2000,
        },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().photos[0]).toMatchObject({
      uploadStatus: 'pending',
      latRounded: 51.51,
      lngRounded: -0.13,
    });
    // Not served before the file arrives.
    expect((await t.call('GET', `/api/photos/${photoId}`)).statusCode).toBe(404);

    const original = await phoneJpeg();
    expect((await sharp(original).metadata()).exif).toBeDefined();
    const up = await t.send('PUT', `/api/photos/${photoId}`, original, 'image/jpeg');
    expect(up.statusCode, up.body).toBe(200);
    expect(up.json()).toMatchObject({ uploadStatus: 'uploaded', width: 2560, height: 1707 });

    const row = t.db.select().from(photos).where(eq(photos.id, photoId)).get()!;
    expect(row.latRounded).toBe(51.51);
    expect(row.lngRounded).toBe(-0.13);
    expect(String(row.latRounded).split('.')[1]!.length).toBeLessThanOrEqual(2);
    expect(row.meta).toMatchObject({ camera: 'TestCam X1', original_width: 3000 });
    expect(row.path).toMatch(/^2026\/11\/[0-9A-Z]{26}\.jpg$/);

    const stored = fs.readFileSync(path.join(t.photoDir, row.path));
    const meta = await sharp(stored).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(stored.includes(Buffer.from('TestCam'))).toBe(false);

    const thumb = await sharp(fs.readFileSync(path.join(t.photoDir, row.thumbPath!))).metadata();
    expect(Math.max(thumb.width!, thumb.height!)).toBe(400);

    const served = await t.call('GET', `/api/photos/${photoId}/thumb`);
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/jpeg');
    expect(served.headers['cache-control']).toContain('private');

    // Sending it again is a no-op.
    expect((await t.send('PUT', `/api/photos/${photoId}`, original, 'image/jpeg')).statusCode).toBe(
      200,
    );
    expect(eventTypes().filter((e) => e === 'photo.uploaded')).toHaveLength(1);
  });

  it('refuses a file that is not an image, and archives photos instead of deleting', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-20');
    const photoId = newId();
    const created = await post({
      block_id: blockId,
      date: '2026-11-23',
      text: 'x',
      photos: [{ id: photoId }],
    });
    expect(created.statusCode).toBe(201);
    const bad = await t.send(
      'PUT',
      `/api/photos/${photoId}`,
      Buffer.from('not a jpeg'),
      'image/jpeg',
    );
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('bad_image');

    const archived = await t.call('POST', `/api/photos/${photoId}/archive`);
    expect(archived.json().archived).toBe(true);
    const p = await t.call('GET', `/api/posts/${created.json().id}`);
    expect(p.json().photos).toHaveLength(0);
    expect(t.db.select().from(photos).all()).toHaveLength(1);
  });

  it('photos can be added to an existing post', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-20');
    const created = await post({ block_id: blockId, date: '2026-11-23', text: 'x' });
    const id = created.json().id as string;
    const res = await t.call('POST', `/api/posts/${id}/photos`, { photos: [{ id: newId() }] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().photos).toHaveLength(1);
  });

  it('photo routes need a session', async () => {
    const res = await t.app.inject({ method: 'GET', url: `/api/photos/${newId()}` });
    expect(res.statusCode).toBe(401);
  });
});

describe('timeline (SPEC §6)', () => {
  it('merges logs, posts, metric entries and block events, newest first, with filters', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-20');
    const log = await t.call('POST', '/api/logs', {
      id: newId(),
      block_id: blockId,
      date: '2026-11-23',
      session_key: 'pm',
      slot_key: 'cleanse',
      status: 'done',
      payload: {},
      logged_at: at('2026-11-23', '09:00').toISOString(),
    });
    expect(log.statusCode, log.body).toBe(201);
    await post({ block_id: blockId, date: '2026-11-22', text: 'Day 3' });
    const photoPost = await post({
      block_id: blockId,
      date: '2026-11-23',
      text: 'Pic',
      photos: [{ id: newId() }],
    });
    expect(photoPost.statusCode).toBe(201);
    const metric = await t.call('POST', '/api/metrics', {
      name: 'Weight',
      unit: 'kg',
      value_kind: 'number',
    });
    await t.call('POST', '/api/metric-entries', {
      id: newId(),
      metric_id: metric.json().id,
      value_num: 72.4,
      logged_at: at('2026-11-23', '07:30').toISOString(),
    });

    const res = await t.call('GET', '/api/timeline');
    expect(res.statusCode, res.body).toBe(200);
    const tl = timelineResponseSchema.parse(res.json());
    expect(tl.days.map((d) => d.date)).toEqual(['2026-11-23', '2026-11-22']);
    const day = tl.days[0]!;
    expect(day.items.map((i) => i.type).sort()).toEqual(['event', 'log', 'metric', 'post'].sort());
    const logItem = day.items.find((i) => i.type === 'log');
    expect(logItem).toMatchObject({
      sessionName: 'PM',
      slotLabel: 'Cleanse',
      itemName: 'Gel Cleanser',
    });
    expect(day.items.find((i) => i.type === 'metric')).toMatchObject({ value: '72.4 kg' });
    // Missed rows the day close wrote stay on Today, not here.
    const all = tl.days.flatMap((d) => d.items);
    expect(all.some((i) => i.type === 'log' && i.log.status === 'missed')).toBe(false);
    expect(all.find((i) => i.type === 'event')).toMatchObject({ text: 'Started: Skin' });

    const photosOnly = timelineResponseSchema.parse(
      (await t.call('GET', '/api/timeline?only=photos')).json(),
    );
    expect(photosOnly.days.flatMap((d) => d.items).map((i) => i.type)).toEqual(['post']);
    const byKind = timelineResponseSchema.parse(
      (await t.call('GET', '/api/timeline?kind=skincare')).json(),
    );
    const kindItems = byKind.days.flatMap((d) => d.items);
    expect(kindItems.some((i) => i.type === 'log')).toBe(true);
    expect(kindItems.some((i) => i.type === 'metric')).toBe(false);
    const byBlock = timelineResponseSchema.parse(
      (await t.call('GET', `/api/timeline?block_id=${blockId}`)).json(),
    );
    expect(byBlock.days.flatMap((d) => d.items).some((i) => i.type === 'metric')).toBe(false);
  });

  it('pages back by `before` until the start of history', async () => {
    const blockId = await activeBlock(skincare(), '2026-11-10');
    await post({ block_id: blockId, date: '2026-11-11', text: 'Early' });
    const first = timelineResponseSchema.parse(
      (await t.call('GET', '/api/timeline?days=7')).json(),
    );
    expect(first.nextBefore).toBe('2026-11-17');
    const second = timelineResponseSchema.parse(
      (await t.call('GET', `/api/timeline?days=7&before=${first.nextBefore}`)).json(),
    );
    expect(second.days.map((d) => d.date)).toEqual(['2026-11-11']);
    expect(second.nextBefore).toBeNull();
  });
});
