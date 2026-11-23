import {
  SEED_FIELDS,
  cleanAliases,
  libraryListQuerySchema,
  newId,
  normalizeName,
  normalizeTags,
  parseLibraryData,
  searchScore,
  type LibraryCreateBody,
  type LibraryItem,
  type LibraryKind,
  type LibraryListResponse,
  type LibraryListQuery,
  type LibraryTagCount,
  type LibraryUpdateBody,
  type MappedExercise,
} from '@replan/shared';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Conn, Db } from '../db/index.js';
import { libraryItems } from '../db/schema.js';
import { ApiError, zodIssues } from '../errors.js';
import { writeEvent } from '../events.js';

export type LibraryRow = typeof libraryItems.$inferSelect;

/** Who and when, for the event each write records. */
export interface ActionContext {
  tz: string;
  now: Date;
}

/** Keys only the server sets inside `data`. */
const SERVER_DATA_KEYS = ['seed_id', 'edited_fields', 'schema_version'];

export function toApiItem(row: LibraryRow): LibraryItem {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    aliases: row.aliases,
    tags: row.tags,
    source: row.source,
    archivedAt: row.archivedAt,
    mergedIntoId: row.mergedIntoId,
    data: row.data as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function validData(kind: LibraryKind, data: unknown) {
  try {
    return parseLibraryData(kind, data);
  } catch (err) {
    if (err instanceof z.ZodError) throw new ApiError(400, 'bad_request', zodIssues(err, 'data'));
    throw err;
  }
}

function stripServerKeys(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).filter(([k]) => !SERVER_DATA_KEYS.includes(k)));
}

export function getItem(db: Pick<Db, 'select'>, id: string): LibraryRow | undefined {
  return db.select().from(libraryItems).where(eq(libraryItems.id, id)).get();
}

function requireItem(db: Pick<Db, 'select'>, id: string): LibraryRow {
  const row = getItem(db, id);
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

/**
 * Another live (not merged) item of `kind` whose name or alias normalises to
 * the same text as one of `names`. Names are unique per kind so that import
 * matching (SPEC §4) is unambiguous (DECISIONS.md #30).
 */
export function findNameClash(
  db: Pick<Db, 'select'>,
  kind: LibraryKind,
  names: readonly string[],
  excludeId: string | null,
): LibraryRow | undefined {
  const wanted = new Set(names.map(normalizeName).filter((n) => n !== ''));
  const rows = db
    .select()
    .from(libraryItems)
    .where(and(eq(libraryItems.kind, kind), isNull(libraryItems.mergedIntoId)))
    .all();
  return rows.find(
    (r) => r.id !== excludeId && [r.name, ...r.aliases].some((n) => wanted.has(normalizeName(n))),
  );
}

function assertNoClash(
  db: Pick<Db, 'select'>,
  kind: LibraryKind,
  names: string[],
  id: string | null,
) {
  const clash = findNameClash(db, kind, names, id);
  if (clash) {
    throw new ApiError(409, 'name_taken', [
      { path: 'name', message: `Already used by "${clash.name}"` },
    ]);
  }
}

// ---- reads -----------------------------------------------------------------

export function listItems(db: Pick<Db, 'select'>, query: LibraryListQuery): LibraryListResponse {
  const q = libraryListQuerySchema.parse(query);
  const conditions = [isNull(libraryItems.mergedIntoId)];
  if (q.kind) conditions.push(eq(libraryItems.kind, q.kind));
  if (q.archived === 'exclude') conditions.push(isNull(libraryItems.archivedAt));
  if (q.archived === 'only') conditions.push(isNotNull(libraryItems.archivedAt));
  const rows = db
    .select()
    .from(libraryItems)
    .where(and(...conditions))
    .all();

  const tags = normalizeTags(q.tags ? q.tags.split(',') : []);
  const scored = rows
    .filter((r) => tags.every((t) => r.tags.includes(t)))
    .map((r) => ({ r, score: q.q ? searchScore(q.q, r.name, r.aliases) : 1 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.r.name.localeCompare(b.r.name, 'en'));

  return {
    total: scored.length,
    items: scored.slice(q.offset, q.offset + q.limit).map((x) => toApiItem(x.r)),
  };
}

/** Tags in use by live, non-archived items (optionally of one kind), most used first. */
export function tagCounts(db: Pick<Db, 'select'>, kind?: LibraryKind): LibraryTagCount[] {
  const conditions = [isNull(libraryItems.mergedIntoId), isNull(libraryItems.archivedAt)];
  if (kind) conditions.push(eq(libraryItems.kind, kind));
  const counts = new Map<string, number>();
  for (const r of db
    .select({ tags: libraryItems.tags })
    .from(libraryItems)
    .where(and(...conditions))
    .all()) {
    for (const t of r.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

// ---- writes ----------------------------------------------------------------

/**
 * Creates an item. The client's ULID is an idempotency key (SPEC §5.11): repeating
 * a create returns the existing item unchanged.
 */
export function createItem(
  db: Conn,
  body: LibraryCreateBody & { source?: LibraryRow['source'] },
  ctx: ActionContext,
): { item: LibraryRow; created: boolean } {
  if (body.id) {
    const existing = getItem(db, body.id);
    if (existing) {
      if (existing.kind !== body.kind || existing.name !== body.name.trim()) {
        throw new ApiError(409, 'id_conflict');
      }
      return { item: existing, created: false };
    }
  }
  const name = body.name.replace(/\s+/g, ' ').trim();
  const aliases = cleanAliases(body.aliases ?? [], name);
  assertNoClash(db, body.kind, [name, ...aliases], null);
  const at = ctx.now.toISOString();
  const row: LibraryRow = {
    id: body.id ?? newId(),
    kind: body.kind,
    name,
    aliases,
    tags: normalizeTags(body.tags ?? []),
    source: body.source ?? 'user',
    archivedAt: null,
    mergedIntoId: null,
    data: validData(body.kind, stripServerKeys(body.data ?? {})),
    createdAt: at,
    updatedAt: at,
  };
  db.transaction((tx) => {
    tx.insert(libraryItems).values(row).run();
    writeEvent(tx, {
      type: 'library.item_created',
      entityType: 'library_item',
      entityId: row.id,
      payload: { kind: row.kind, name: row.name, source: row.source },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return { item: row, created: true };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Edits name, aliases, tags or data. On seeded items, edited fields are protected from the seed. */
export function updateItem(
  db: Conn,
  id: string,
  body: LibraryUpdateBody,
  ctx: ActionContext,
): LibraryRow {
  const current = requireItem(db, id);
  if (current.mergedIntoId) throw new ApiError(409, 'merged');

  const name = body.name !== undefined ? body.name.replace(/\s+/g, ' ').trim() : current.name;
  const aliases = cleanAliases(body.aliases ?? current.aliases, name);
  const tags = body.tags !== undefined ? normalizeTags(body.tags) : current.tags;
  const currentData = current.data as Record<string, unknown>;
  const data = body.data
    ? validData(current.kind, { ...currentData, ...stripServerKeys(body.data) })
    : (currentData as LibraryRow['data']);

  const changes: Record<string, { from: unknown; to: unknown }> = {};
  if (name !== current.name) changes.name = { from: current.name, to: name };
  if (!same(aliases, current.aliases)) changes.aliases = { from: current.aliases, to: aliases };
  if (!same(tags, current.tags)) changes.tags = { from: current.tags, to: tags };
  const nextData = data as Record<string, unknown>;
  for (const key of new Set([...Object.keys(currentData), ...Object.keys(nextData)])) {
    if (SERVER_DATA_KEYS.includes(key)) continue;
    if (!same(currentData[key], nextData[key])) {
      changes[`data.${key}`] = { from: currentData[key] ?? null, to: nextData[key] ?? null };
    }
  }
  if (Object.keys(changes).length === 0) return current;

  if (changes.name || changes.aliases) assertNoClash(db, current.kind, [name, ...aliases], id);

  // Remember which seeded fields the user changed, so re-seeding leaves them alone.
  if (current.source === 'seed' && 'seed_id' in nextData) {
    const edited = new Set((nextData.edited_fields as string[] | undefined) ?? []);
    for (const key of Object.keys(changes)) {
      const field = key.startsWith('data.') ? key.slice(5) : key;
      if ((SEED_FIELDS as readonly string[]).includes(field)) edited.add(field);
    }
    nextData.edited_fields = [...edited].sort();
  }

  const updated: LibraryRow = {
    ...current,
    name,
    aliases,
    tags,
    data: nextData as LibraryRow['data'],
    updatedAt: ctx.now.toISOString(),
  };
  db.transaction((tx) => {
    tx.update(libraryItems)
      .set({ name, aliases, tags, data: updated.data, updatedAt: updated.updatedAt })
      .where(eq(libraryItems.id, id))
      .run();
    writeEvent(tx, {
      type: 'library.item_updated',
      entityType: 'library_item',
      entityId: id,
      payload: { changes },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return updated;
}

/** Archives (hides from pickers, keeps history) or restores an item. Idempotent. */
export function setArchived(
  db: Conn,
  id: string,
  archived: boolean,
  ctx: ActionContext,
): LibraryRow {
  const current = requireItem(db, id);
  if (current.mergedIntoId) throw new ApiError(409, 'merged');
  if ((current.archivedAt !== null) === archived) return current;
  if (!archived) assertNoClash(db, current.kind, [current.name, ...current.aliases], id);
  const archivedAt = archived ? ctx.now.toISOString() : null;
  db.transaction((tx) => {
    tx.update(libraryItems)
      .set({ archivedAt, updatedAt: ctx.now.toISOString() })
      .where(eq(libraryItems.id, id))
      .run();
    writeEvent(tx, {
      type: archived ? 'library.item_archived' : 'library.item_unarchived',
      entityType: 'library_item',
      entityId: id,
      payload: { name: current.name },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return { ...current, archivedAt, updatedAt: ctx.now.toISOString() };
}

/**
 * Merges a duplicate into the item that stays (DECISIONS.md #31): the target gains
 * the source's name and aliases as aliases; the source is archived and points at
 * the target, so anything referring to it resolves to the target.
 */
export function mergeItems(
  db: Conn,
  sourceId: string,
  targetId: string,
  ctx: ActionContext,
): LibraryRow {
  if (sourceId === targetId) throw new ApiError(400, 'same_item');
  const source = requireItem(db, sourceId);
  const target = requireItem(db, targetId);
  if (source.mergedIntoId || target.mergedIntoId) throw new ApiError(409, 'merged');
  if (source.kind !== target.kind) throw new ApiError(409, 'kind_mismatch');

  const aliases = cleanAliases([...target.aliases, source.name, ...source.aliases], target.name);
  const at = ctx.now.toISOString();
  db.transaction((tx) => {
    // Clear the source's names first so they can move to the target.
    tx.update(libraryItems)
      .set({ mergedIntoId: target.id, archivedAt: source.archivedAt ?? at, updatedAt: at })
      .where(eq(libraryItems.id, source.id))
      .run();
    tx.update(libraryItems)
      .set({ aliases, updatedAt: at })
      .where(eq(libraryItems.id, target.id))
      .run();
    // Items merged into the source earlier now point straight at the target.
    tx.update(libraryItems)
      .set({ mergedIntoId: target.id, updatedAt: at })
      .where(eq(libraryItems.mergedIntoId, source.id))
      .run();
    writeEvent(tx, {
      type: 'library.items_merged',
      entityType: 'library_item',
      entityId: target.id,
      payload: { source_id: source.id, source_name: source.name, target_id: target.id },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return { ...target, aliases, updatedAt: at };
}

// ---- seed ----------------------------------------------------------------

export interface SeedResult {
  created: number;
  updated: number;
  unchanged: number;
  /** User items with the same name, now linked to the seed id but left as the user made them. */
  linked: number;
  /** Seeded items that were merged into another item. */
  skipped: number;
}

/**
 * Inserts or updates seeded exercises keyed by `data.seed_id` (SPEC §11). Idempotent;
 * never overwrites fields listed in `data.edited_fields`. Writes one `library.seeded`
 * event with the counts (DECISIONS.md #32).
 */
export function seedExercises(
  db: Conn,
  exercises: readonly MappedExercise[],
  ctx: ActionContext & { sourceRef: string },
): SeedResult {
  const result: SeedResult = { created: 0, updated: 0, unchanged: 0, linked: 0, skipped: 0 };
  const at = ctx.now.toISOString();

  db.transaction((tx) => {
    const all = tx.select().from(libraryItems).where(eq(libraryItems.kind, 'exercise')).all();
    const bySeedId = new Map<string, LibraryRow>();
    const byName = new Map<string, LibraryRow>();
    for (const r of all) {
      const seedId = (r.data as { seed_id?: string }).seed_id;
      if (seedId) bySeedId.set(seedId, r);
      if (!r.mergedIntoId) for (const n of [r.name, ...r.aliases]) byName.set(normalizeName(n), r);
    }

    for (const ex of exercises) {
      const existing = bySeedId.get(ex.seedId);
      if (!existing) {
        const sameName = byName.get(normalizeName(ex.name));
        if (sameName) {
          // A user item already has this name: link it, keep every value the user set.
          const data = sameName.data as Record<string, unknown>;
          if (data.seed_id === undefined) {
            tx.update(libraryItems)
              .set({
                data: {
                  ...data,
                  seed_id: ex.seedId,
                  edited_fields: [...SEED_FIELDS],
                } as LibraryRow['data'],
                updatedAt: at,
              })
              .where(eq(libraryItems.id, sameName.id))
              .run();
            result.linked++;
          } else {
            result.skipped++;
          }
          continue;
        }
        const row: LibraryRow = {
          id: newId(),
          kind: 'exercise',
          name: ex.name,
          aliases: [],
          tags: ex.tags,
          source: 'seed',
          archivedAt: null,
          mergedIntoId: null,
          data: ex.data,
          createdAt: at,
          updatedAt: at,
        };
        tx.insert(libraryItems).values(row).run();
        byName.set(normalizeName(row.name), row);
        result.created++;
        continue;
      }
      if (existing.mergedIntoId) {
        result.skipped++;
        continue;
      }

      const current = existing.data as Record<string, unknown>;
      const edited = new Set((current.edited_fields as string[] | undefined) ?? []);
      const nextData: Record<string, unknown> = { ...current };
      const seeded = ex.data as Record<string, unknown>;
      for (const field of SEED_FIELDS) {
        if (field === 'name' || field === 'tags' || edited.has(field)) continue;
        nextData[field] = seeded[field];
      }
      const name = edited.has('name') ? existing.name : ex.name;
      const tags = edited.has('tags') ? existing.tags : ex.tags;
      if (name !== existing.name && findNameClash(tx, 'exercise', [name], existing.id)) {
        result.unchanged++;
        continue;
      }
      if (name === existing.name && same(tags, existing.tags) && same(nextData, current)) {
        result.unchanged++;
        continue;
      }
      tx.update(libraryItems)
        .set({ name, tags, data: nextData as LibraryRow['data'], updatedAt: at })
        .where(eq(libraryItems.id, existing.id))
        .run();
      result.updated++;
    }

    writeEvent(tx, {
      type: 'library.seeded',
      entityType: 'library',
      entityId: null,
      payload: { source: ctx.sourceRef, ...result },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return result;
}

/** How many exercises came from the seed (for the More screen hint). */
export function seededCount(db: Pick<Db, 'select'>): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(libraryItems)
      .where(eq(libraryItems.source, 'seed'))
      .get()?.n ?? 0
  );
}
