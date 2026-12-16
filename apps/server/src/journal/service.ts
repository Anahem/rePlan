import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  THUMB_EDGE,
  addPhotosBodySchema,
  dateInPostRange,
  postCreateBodySchema,
  postEditBodySchema,
  roundCoord,
  type Photo,
  type PhotoMetaInput,
  type Post,
} from '@replan/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import type { Config } from '../config.js';
import type { Conn } from '../db/index.js';
import { blocks, journalPosts, photos } from '../db/schema.js';
import { ApiError, parseBody } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { todayFor } from '../blocks/service.js';
import { getSetting } from '../settings.js';

export type PostRow = typeof journalPosts.$inferSelect;
export type PhotoRow = typeof photos.$inferSelect;

/** Where photo files live: `DATA_DIR/photos`, or a temporary folder for an in-memory database. */
export function photoDirFor(config: Pick<Config, 'DATA_DIR'>): string {
  if (config.DATA_DIR === ':memory:')
    return fs.mkdtempSync(path.join(os.tmpdir(), 'replan-photos-'));
  return path.join(config.DATA_DIR, 'photos');
}

function event(
  db: Conn,
  ctx: ActionContext,
  type: string,
  entityType: string,
  entityId: string,
  payload: Record<string, unknown> = {},
) {
  writeEvent(db, { type, entityType, entityId, payload, tz: ctx.tz, at: ctx.now });
}

export function toPhoto(row: PhotoRow): Photo {
  return {
    id: row.id,
    postId: row.postId,
    width: row.width,
    height: row.height,
    takenAt: row.takenAt,
    latRounded: row.latRounded,
    lngRounded: row.lngRounded,
    uploadStatus: row.uploadStatus,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt,
  };
}

/** Posts with their photos (archived ones left out) and block names. */
export function toPosts(db: Conn, rows: PostRow[]): Post[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const pics = db
    .select()
    .from(photos)
    .where(inArray(photos.postId, ids))
    .orderBy(asc(photos.createdAt), asc(photos.id))
    .all()
    .filter((p) => p.archivedAt === null);
  const blockRows = db
    .select({ id: blocks.id, name: blocks.name, kind: blocks.kind })
    .from(blocks)
    .where(inArray(blocks.id, [...new Set(rows.map((r) => r.blockId))]))
    .all();
  const byBlock = new Map(blockRows.map((b) => [b.id, b]));
  return rows.map((r) => ({
    id: r.id,
    blockId: r.blockId,
    blockName: byBlock.get(r.blockId)?.name ?? '',
    kind: byBlock.get(r.blockId)?.kind ?? 'skincare',
    date: r.date,
    text: r.text,
    createdAt: r.createdAt,
    tz: r.tz,
    photos: pics.filter((p) => p.postId === r.id).map(toPhoto),
  }));
}

function requirePost(db: Conn, id: string): PostRow {
  const row = db.select().from(journalPosts).where(eq(journalPosts.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

export function getPost(db: Conn, id: string): Post {
  return toPosts(db, [requirePost(db, id)])[0]!;
}

/** Photo rows waiting for their file; coordinates are rounded before they are stored. */
function insertPhotos(
  db: Conn,
  postId: string,
  metas: (PhotoMetaInput & { id: string })[],
  ctx: ActionContext,
) {
  const at = ctx.now.toISOString();
  const yyyy = at.slice(0, 4);
  const mm = at.slice(5, 7);
  for (const m of metas) {
    const existing = db.select().from(photos).where(eq(photos.id, m.id)).get();
    if (existing) {
      if (existing.postId !== postId) throw new ApiError(409, 'id_taken');
      continue;
    }
    db.insert(photos)
      .values({
        id: m.id,
        postId,
        path: `${yyyy}/${mm}/${m.id}.jpg`,
        thumbPath: `${yyyy}/${mm}/${m.id}.thumb.jpg`,
        takenAt: m.taken_at ?? null,
        latRounded: roundCoord(m.lat),
        lngRounded: roundCoord(m.lng),
        meta: {
          schema_version: 1,
          camera: m.camera ?? null,
          lens: m.lens ?? null,
          original_width: m.original_width ?? null,
          original_height: m.original_height ?? null,
        },
        uploadStatus: 'pending',
        createdAt: at,
      })
      .run();
  }
}

/**
 * New post (SPEC §8): one block, one date inside the block's range. The block may be
 * archived. Idempotent by the client's ULID.
 */
export function createPost(
  db: Conn,
  raw: unknown,
  ctx: ActionContext,
): { post: Post; created: boolean } {
  const body = parseBody(postCreateBodySchema, raw);
  return db.transaction((tx) => {
    const existing = tx.select().from(journalPosts).where(eq(journalPosts.id, body.id)).get();
    if (existing) return { post: getPost(tx, existing.id), created: false };
    const block = tx.select().from(blocks).where(eq(blocks.id, body.block_id)).get();
    if (!block) throw new ApiError(404, 'not_found');
    if (!dateInPostRange(body.date, block, todayFor(tx, ctx))) {
      throw new ApiError(409, 'outside_block', [
        { path: 'date', message: 'The date is outside the block’s dates' },
      ]);
    }
    tx.insert(journalPosts)
      .values({
        id: body.id,
        blockId: block.id,
        date: body.date,
        text: body.text || null,
        createdAt: ctx.now.toISOString(),
        tz: ctx.tz,
      })
      .run();
    insertPhotos(tx, body.id, body.photos, ctx);
    event(tx, ctx, 'journal.posted', 'journal_post', body.id, {
      block_id: block.id,
      date: body.date,
      photos: body.photos.map((p) => p.id),
    });
    return { post: getPost(tx, body.id), created: true };
  });
}

/** Text edit: the old text goes in the event (SPEC §8). */
export function editPost(db: Conn, id: string, raw: unknown, ctx: ActionContext): Post {
  const body = parseBody(postEditBodySchema, raw);
  return db.transaction((tx) => {
    const post = requirePost(tx, id);
    const text = body.text || null;
    if (text === post.text) return getPost(tx, id);
    const livePhotos = tx
      .select({ id: photos.id })
      .from(photos)
      .where(and(eq(photos.postId, id), isNull(photos.archivedAt)))
      .all().length;
    if (!text && livePhotos === 0) {
      throw new ApiError(400, 'bad_request', [
        { path: 'text', message: 'A post needs text, a photo, or both' },
      ]);
    }
    tx.update(journalPosts).set({ text }).where(eq(journalPosts.id, id)).run();
    event(tx, ctx, 'journal.edited', 'journal_post', id, { old_text: post.text, text });
    return getPost(tx, id);
  });
}

export function addPhotos(db: Conn, id: string, raw: unknown, ctx: ActionContext): Post {
  const body = parseBody(addPhotosBodySchema, raw);
  return db.transaction((tx) => {
    requirePost(tx, id);
    insertPhotos(tx, id, body.photos, ctx);
    event(tx, ctx, 'journal.photos_added', 'journal_post', id, {
      photos: body.photos.map((p) => p.id),
    });
    return getPost(tx, id);
  });
}

function requirePhoto(db: Conn, id: string): PhotoRow {
  const row = db.select().from(photos).where(eq(photos.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

/** Archive, never delete (SPEC §8). Archiving twice is a no-op. */
export function archivePhoto(db: Conn, id: string, ctx: ActionContext): Photo {
  return db.transaction((tx) => {
    const row = requirePhoto(tx, id);
    if (row.archivedAt) return toPhoto(row);
    tx.update(photos).set({ archivedAt: ctx.now.toISOString() }).where(eq(photos.id, id)).run();
    event(tx, ctx, 'photo.archived', 'photo', id, { post_id: row.postId });
    return toPhoto(requirePhoto(tx, id));
  });
}

async function writeAtomic(file: string, data: Buffer) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, data);
  await fs.promises.rename(tmp, file);
}

/**
 * Stores an uploaded photo (SPEC §8 step 4): re-encoded by sharp, which drops all
 * metadata (EXIF, GPS, ICC, XMP), turned upright first, plus a 400 px thumbnail.
 * Sending the same photo again is a no-op.
 */
export async function uploadPhoto(
  db: Conn,
  photoDir: string,
  id: string,
  data: Buffer,
  ctx: ActionContext,
): Promise<Photo> {
  const row = requirePhoto(db, id);
  if (row.uploadStatus === 'uploaded') return toPhoto(row);
  const maxEdge = getSetting(db, 'photo_max_edge');
  let full: { data: Buffer; info: sharp.OutputInfo };
  let thumb: Buffer;
  try {
    full = await sharp(data, { failOn: 'error' })
      .rotate()
      .resize({
        width: maxEdge,
        height: maxEdge,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    thumb = await sharp(full.data)
      .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  } catch {
    throw new ApiError(400, 'bad_image', [{ path: 'body', message: 'Not an image we can read' }]);
  }
  await writeAtomic(path.join(photoDir, row.path), full.data);
  await writeAtomic(path.join(photoDir, row.thumbPath ?? `${row.path}.thumb.jpg`), thumb);
  return db.transaction((tx) => {
    tx.update(photos)
      .set({
        width: full.info.width,
        height: full.info.height,
        bytes: full.data.length,
        uploadStatus: 'uploaded',
      })
      .where(eq(photos.id, id))
      .run();
    event(tx, ctx, 'photo.uploaded', 'photo', id, {
      post_id: row.postId,
      bytes: full.data.length,
      width: full.info.width,
      height: full.info.height,
    });
    return toPhoto(requirePhoto(tx, id));
  });
}

/** The stored file of an uploaded photo, or 404. */
export function photoFile(db: Conn, photoDir: string, id: string, thumb: boolean): string {
  const row = requirePhoto(db, id);
  if (row.uploadStatus !== 'uploaded') throw new ApiError(404, 'not_uploaded');
  const rel = thumb ? (row.thumbPath ?? row.path) : row.path;
  return path.join(photoDir, rel);
}
