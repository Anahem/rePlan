import {
  ITEM_KIND_FOR_BLOCK,
  LIBRARY_CSV_COLUMNS,
  libraryCsvRowSchema,
  normalizeName,
  parseCsv,
  type CsvPreview,
  type CsvPreviewRow,
  cleanAliases,
  defaultValues,
  eachSlot,
  mapDefaults,
  matchName,
  newId,
  parseDefinitionText,
  satisfiesTags,
  type BlockDefinition,
  type DefinitionIssue,
  type ImportFix,
  type ImportPreview,
  type ResolvedItem,
  type UnmatchedName,
} from '@replan/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { createDraft } from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import { imports, libraryItems } from '../db/schema.js';
import { ApiError, zodIssues } from '../errors.js';
import { writeEvent } from '../events.js';
import { createItem, findNameClash, type ActionContext } from '../library/service.js';

type ItemRow = typeof libraryItems.$inferSelect;
type ImportRow = typeof imports.$inferSelect;

/** Imported JSON is capped so a paste can't bloat the database. */
export const MAX_IMPORT_BYTES = 256 * 1024;

const toResolved = (r: ItemRow): ResolvedItem => ({
  id: r.id,
  name: r.name,
  tags: r.tags,
  archived: r.archivedAt !== null,
});

/** Live (not merged) library items of the block's item kind, archived included. */
function candidates(db: Conn, def: BlockDefinition): ItemRow[] {
  return db
    .select()
    .from(libraryItems)
    .where(
      and(eq(libraryItems.kind, ITEM_KIND_FOR_BLOCK[def.kind]), isNull(libraryItems.mergedIntoId)),
    )
    .all();
}

interface Resolution {
  matched: Map<string, ItemRow>;
  unmatched: UnmatchedName[];
}

/** SPEC §4 steps 2–3 for every default name in the definition. */
function resolveNames(def: BlockDefinition, items: ItemRow[]): Resolution {
  const matched = new Map<string, ItemRow>();
  const unmatched: UnmatchedName[] = [];
  const slots = eachSlot(def);
  for (const name of defaultValues(def)) {
    const r = matchName(name, items);
    if (r.kind === 'match') {
      matched.set(name, r.item);
      continue;
    }
    const uses = slots.filter((s) => s.slot.default === name);
    unmatched.push({
      name,
      paths: uses.map((s) => `${s.path}.default`),
      tags: uses[0]?.slot.tags ?? [],
      suggestions: r.suggestions.map((s) => ({ id: s.item.id, name: s.item.name, score: s.score })),
    });
  }
  return { matched, unmatched };
}

/** SPEC §4 step 5: warnings that don't block the import. */
export function importWarnings(
  def: BlockDefinition,
  items: ItemRow[],
  matched: Map<string, ItemRow>,
): DefinitionIssue[] {
  const live = items.filter((i) => i.archivedAt === null);
  const out: DefinitionIssue[] = [];
  for (const ref of eachSlot(def)) {
    const { slot } = ref;
    if (slot.tags.length > 0 && !live.some((i) => satisfiesTags(i.tags, slot.tags))) {
      out.push({
        path: `${ref.path}.tags`,
        message: `No library item has all of these tags: ${slot.tags.join(', ')}`,
      });
    }
    const item = slot.default !== undefined ? matched.get(slot.default) : undefined;
    if (item && !satisfiesTags(item.tags, slot.tags)) {
      const missing = slot.tags.filter((t) => !item.tags.includes(t));
      out.push({
        path: `${ref.path}.default`,
        message: `"${item.name}" doesn't have the slot's tags: ${missing.join(', ')}`,
      });
    }
    if (item?.archivedAt) {
      out.push({ path: `${ref.path}.default`, message: `"${item.name}" is archived` });
    }
  }
  return out;
}

function previewOf(row: ImportRow): ImportPreview | CsvPreview {
  return {
    importId: row.id,
    status: row.status,
    ...(row.preview as Omit<ImportPreview, 'importId' | 'status'>),
  };
}

/**
 * SPEC §4 steps 1–5: parse, validate, match names, suggest, warn. Every attempt
 * is stored in `imports` with an event; an invalid file is stored as rejected.
 */
export function previewBlockImport(db: Conn, raw: string, ctx: ActionContext): ImportPreview {
  if (Buffer.byteLength(raw) > MAX_IMPORT_BYTES) throw new ApiError(413, 'too_large');
  const parsed = parseDefinitionText(raw);
  const id = newId();
  let preview: Omit<ImportPreview, 'importId' | 'status'>;
  let status: ImportRow['status'];
  if (!parsed.ok) {
    status = 'rejected';
    preview = {
      valid: false,
      errors: parsed.issues,
      warnings: [],
      unmatched: [],
      definition: null,
      matched: {},
    };
  } else {
    const def = parsed.definition;
    const items = candidates(db, def);
    const { matched, unmatched } = resolveNames(def, items);
    status = 'previewed';
    preview = {
      valid: true,
      errors: [],
      warnings: importWarnings(def, items, matched),
      unmatched,
      definition: def,
      matched: Object.fromEntries([...matched].map(([n, r]) => [n, toResolved(r)])),
    };
  }
  db.transaction((tx) => {
    tx.insert(imports)
      .values({ id, kind: 'block', raw, preview, status, createdAt: ctx.now.toISOString() })
      .run();
    writeEvent(tx, {
      type: status === 'rejected' ? 'import.rejected' : 'import.previewed',
      entityType: 'import',
      entityId: id,
      payload:
        status === 'rejected'
          ? { reason: 'invalid', errors: preview.errors.length }
          : { unmatched: preview.unmatched.length, warnings: preview.warnings.length },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return { importId: id, status, ...preview };
}

function requireImport(db: Conn, id: string): ImportRow {
  const row = db.select().from(imports).where(eq(imports.id, id)).get();
  if (!row) throw new ApiError(404, 'not_found');
  return row;
}

export function getImport(db: Conn, id: string): ImportPreview | CsvPreview {
  return previewOf(requireImport(db, id));
}

/**
 * SPEC §4 steps 4 and 6: apply the fixes (map → save the original spelling as an
 * alias; create → new library item), then save a draft with revision 1 (reason
 * `import`). All in one transaction.
 */
export function confirmBlockImport(
  db: Conn,
  importId: string,
  fixes: Record<string, ImportFix>,
  ctx: ActionContext,
): { blockId: string } {
  const row = requireImport(db, importId);
  if (row.status === 'imported') {
    const done = (row.mapping as { block_id?: string } | null)?.block_id;
    if (done) return { blockId: done }; // idempotent retry
  }
  if (row.status !== 'previewed') throw new ApiError(409, 'not_previewed');
  const parsed = parseDefinitionText(row.raw);
  if (!parsed.ok) throw new ApiError(409, 'not_previewed');
  const def = parsed.definition;
  const itemKind = ITEM_KIND_FOR_BLOCK[def.kind];

  return db.transaction((tx) => {
    // Re-match: the library may have changed since the preview.
    const items = candidates(tx, def);
    const { matched, unmatched } = resolveNames(def, items);
    const missing = unmatched.filter((u) => !fixes[u.name]);
    if (missing.length > 0) {
      throw new ApiError(
        400,
        'unresolved_names',
        missing.map((u) => ({ path: u.paths[0] ?? '', message: `"${u.name}" needs a fix` })),
      );
    }

    for (const u of unmatched) {
      const fix = fixes[u.name]!;
      if (fix.action === 'map') {
        const target = tx.select().from(libraryItems).where(eq(libraryItems.id, fix.itemId)).get();
        if (!target || target.mergedIntoId || target.kind !== itemKind) {
          throw new ApiError(400, 'bad_request', [
            { path: u.paths[0] ?? '', message: `Pick an existing ${itemKind} for "${u.name}"` },
          ]);
        }
        const aliases = cleanAliases([...target.aliases, u.name], target.name);
        const clash = findNameClash(tx, itemKind, [u.name], target.id);
        if (clash) {
          throw new ApiError(409, 'name_taken', [
            { path: u.paths[0] ?? '', message: `"${u.name}" is already used by "${clash.name}"` },
          ]);
        }
        tx.update(libraryItems)
          .set({ aliases, updatedAt: ctx.now.toISOString() })
          .where(eq(libraryItems.id, target.id))
          .run();
        writeEvent(tx, {
          type: 'library.item_updated',
          entityType: 'library_item',
          entityId: target.id,
          payload: {
            changes: { aliases: { from: target.aliases, to: aliases } },
            import_id: importId,
          },
          tz: ctx.tz,
          at: ctx.now,
        });
        matched.set(u.name, { ...target, aliases });
      } else {
        const data: Record<string, unknown> =
          itemKind === 'exercise'
            ? { log_type: fix.log_type ?? 'weight_reps', per_side: fix.per_side ?? false }
            : {};
        const { item } = createItem(
          tx,
          { kind: itemKind, name: u.name, tags: fix.tags ?? u.tags, data, source: 'import' },
          ctx,
        );
        matched.set(u.name, item);
      }
    }

    const stored = mapDefaults(def, (name) => matched.get(name)!.id);
    const block = createDraft(tx, { definition: stored, reason: 'import' }, ctx);
    const mapping = {
      block_id: block.id,
      fixes,
      matched: Object.fromEntries([...matched].map(([n, r]) => [n, r.id])),
    };
    tx.update(imports).set({ status: 'imported', mapping }).where(eq(imports.id, importId)).run();
    writeEvent(tx, {
      type: 'import.completed',
      entityType: 'import',
      entityId: importId,
      payload: {
        block_id: block.id,
        mapped: Object.values(fixes).filter((f) => f.action === 'map').length,
        created: Object.values(fixes).filter((f) => f.action === 'create').length,
      },
      tz: ctx.tz,
      at: ctx.now,
    });
    return { blockId: block.id };
  });
}

/** "Reject the whole import" (SPEC §4 step 4). */
export function rejectImport(db: Conn, importId: string, ctx: ActionContext): void {
  const row = requireImport(db, importId);
  if (row.status !== 'previewed') return;
  db.transaction((tx) => {
    tx.update(imports).set({ status: 'rejected' }).where(eq(imports.id, importId)).run();
    writeEvent(tx, {
      type: 'import.rejected',
      entityType: 'import',
      entityId: importId,
      payload: { reason: 'user' },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
}

// ---- library CSV (SPEC §4) ---------------------------------------------------

/** Validates each row and checks it against the library. Stored like block imports. */
export function previewLibraryCsv(db: Conn, raw: string, ctx: ActionContext): CsvPreview {
  if (Buffer.byteLength(raw) > MAX_IMPORT_BYTES) throw new ApiError(413, 'too_large');
  const preview = buildCsvPreview(db, raw);
  const id = newId();
  const status: ImportRow['status'] = preview.errors.length > 0 ? 'rejected' : 'previewed';
  db.transaction((tx) => {
    tx.insert(imports)
      .values({
        id,
        kind: 'library_csv',
        raw,
        preview: preview as unknown as Record<string, unknown>,
        status,
        createdAt: ctx.now.toISOString(),
      })
      .run();
    writeEvent(tx, {
      type: status === 'rejected' ? 'import.rejected' : 'import.previewed',
      entityType: 'import',
      entityId: id,
      payload: {
        kind: 'library_csv',
        new: preview.rows.filter((r) => r.status === 'new').length,
        exists: preview.rows.filter((r) => r.status === 'exists').length,
        errors: preview.rows.filter((r) => r.status === 'error').length + preview.errors.length,
      },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return { importId: id, status, ...preview };
}

function buildCsvPreview(db: Conn, raw: string): Omit<CsvPreview, 'importId' | 'status'> {
  const table = parseCsv(raw);
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const missing = ['name', 'kind'].filter((c) => !header.includes(c));
  const unknown = header.filter((h) => !(LIBRARY_CSV_COLUMNS as readonly string[]).includes(h));
  const errors: DefinitionIssue[] = [];
  if (missing.length)
    errors.push({ path: 'header', message: `Missing column(s): ${missing.join(', ')}` });
  if (unknown.length)
    errors.push({ path: 'header', message: `Unknown column(s): ${unknown.join(', ')}` });
  if (table.length < 2) errors.push({ path: 'rows', message: 'No rows after the header' });
  if (errors.length) return { errors, rows: [] };

  const rows: CsvPreviewRow[] = [];
  const seenInFile = new Map<string, number>();
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const obj = Object.fromEntries(header.map((h, j) => [h, cells[j] ?? '']));
    const parsed = libraryCsvRowSchema.safeParse(obj);
    const name = String(obj.name ?? '').trim();
    const kind = String(obj.kind ?? '')
      .trim()
      .toLowerCase();
    if (!parsed.success) {
      rows.push({
        line,
        name,
        kind,
        status: 'error',
        errors: zodIssues(parsed.error),
        existing: null,
      });
      return;
    }
    const r = parsed.data;
    const key = `${r.kind}:${normalizeName(r.name)}`;
    if (seenInFile.has(key)) {
      rows.push({
        line,
        name: r.name,
        kind: r.kind,
        status: 'error',
        errors: [{ path: 'name', message: `Same name as line ${seenInFile.get(key)}` }],
        existing: null,
      });
      return;
    }
    seenInFile.set(key, line);
    const clash = findNameClash(db, r.kind, [r.name, ...r.aliases], null);
    rows.push({
      line,
      name: r.name,
      kind: r.kind,
      status: clash ? 'exists' : 'new',
      errors: [],
      existing: clash ? { id: clash.id, name: clash.name } : null,
    });
  });
  return { errors: [], rows };
}

/** Creates the `new` rows (source `import`); rows that exist or have errors are skipped. */
export function confirmLibraryCsv(
  db: Conn,
  importId: string,
  ctx: ActionContext,
): { created: number } {
  const row = requireImport(db, importId);
  if (row.kind !== 'library_csv') throw new ApiError(404, 'not_found');
  if (row.status === 'imported')
    return { created: (row.mapping as { created?: number })?.created ?? 0 };
  if (row.status !== 'previewed') throw new ApiError(409, 'not_previewed');
  return db.transaction((tx) => {
    const preview = buildCsvPreview(tx, row.raw);
    const table = parseCsv(row.raw);
    const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
    let created = 0;
    for (const p of preview.rows) {
      if (p.status !== 'new') continue;
      const cells = table[p.line - 1] ?? [];
      const r = libraryCsvRowSchema.parse(
        Object.fromEntries(header.map((h, j) => [h, cells[j] ?? ''])),
      );
      const data: Record<string, unknown> =
        r.kind === 'exercise'
          ? {
              log_type: r.log_type ?? 'weight_reps',
              per_side: r.per_side ?? false,
              equipment: r.equipment ?? null,
              primary_muscles: r.primary_muscles,
            }
          : {};
      createItem(
        tx,
        { kind: r.kind, name: r.name, tags: r.tags, aliases: r.aliases, data, source: 'import' },
        ctx,
      );
      created++;
    }
    tx.update(imports)
      .set({ status: 'imported', mapping: { created } })
      .where(eq(imports.id, importId))
      .run();
    writeEvent(tx, {
      type: 'import.completed',
      entityType: 'import',
      entityId: importId,
      payload: { kind: 'library_csv', created },
      tz: ctx.tz,
      at: ctx.now,
    });
    return { created };
  });
}
