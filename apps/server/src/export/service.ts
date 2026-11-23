import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentEntries, currentLogs, newId, toCsv } from '@replan/shared';
import { zipSync, type Zippable } from 'fflate';
import { z } from 'zod';
import { exportBlock } from '../blocks/service.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { ApiError, parseBody } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { VERSION } from '../version.js';

/** Tables in the export (SPEC §9). Auth tables hold secrets and stay out (DECISIONS.md #83). */
const PLAIN_TABLES = [
  'library_items',
  'blocks',
  'block_revisions',
  'block_pauses',
  'journal_posts',
  'photos',
  'metric_definitions',
  'replan_requests',
  'replan_proposals',
  'swap_prompts',
  'imports',
  'settings',
  'events',
] as const;

/** Versioned tables: latest versions, plus `_history` with every version. */
const VERSIONED = ['slot_logs', 'metric_entries', 'day_plans'] as const;

type Row = Record<string, unknown>;

export const exportBodySchema = z.strictObject({ include_photos: z.boolean().default(false) });

/** Where finished exports wait for their one download. */
export function exportDirFor(config: Pick<Config, 'DATA_DIR'>): string {
  if (config.DATA_DIR === ':memory:')
    return fs.mkdtempSync(path.join(os.tmpdir(), 'replan-exports-'));
  return path.join(config.DATA_DIR, 'exports');
}

function rowsOf(db: Db, table: string): Row[] {
  const rows = db.$client.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all() as Row[];
  // Push keys and subscriptions are secrets for this server only (DECISIONS.md #85).
  if (table === 'settings') return rows.filter((r) => !String(r.key).startsWith('push.'));
  return rows;
}

function columnsOf(db: Db, table: string): string[] {
  return (db.$client.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map(
    (c) => c.name,
  );
}

const parse = (v: unknown): Record<string, unknown> | null => {
  if (typeof v !== 'string') return null;
  try {
    const j = JSON.parse(v) as unknown;
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** slot_logs with the payload and estimate flattened into columns. */
const LOG_EXTRA = [
  'set_count',
  'sets',
  'text',
  'notes',
  'ai_rating',
  'ai_kcal_low',
  'ai_kcal_high',
  'ai_note',
];
function flattenLog(r: Row): Row {
  const p = parse(r.payload) ?? {};
  const e = parse(r.ai_estimate);
  const sets = Array.isArray(p.sets) ? p.sets.length : 0;
  return {
    ...r,
    set_count: p.set_count ?? null,
    sets,
    text: p.text ?? null,
    notes: p.notes ?? null,
    ai_rating: e?.rating ?? null,
    ai_kcal_low: e?.kcal_low ?? null,
    ai_kcal_high: e?.kcal_high ?? null,
    ai_note: e?.note ?? null,
  };
}

const SET_COLUMNS = [
  'log_id',
  'block_id',
  'block_name',
  'date',
  'session_key',
  'slot_key',
  'item_id',
  'item_name',
  'detail_level',
  'set_number',
  'set_type',
  'weight_kg',
  'reps',
  'duration_s',
  'distance_m',
] as const;

/** One row per set of the latest workout logs (SPEC §9, acceptance test 16). */
function setRows(db: Db, logs: Row[]): Row[] {
  const blocks = new Map(rowsOf(db, 'blocks').map((b) => [b.id as string, b]));
  const items = new Map(
    (
      db.$client.prepare('SELECT id, name FROM library_items').all() as {
        id: string;
        name: string;
      }[]
    ).map((i) => [i.id, i.name]),
  );
  const out: Row[] = [];
  for (const l of logs) {
    const block = blocks.get(l.block_id as string);
    if (block?.kind !== 'workout' || l.deleted) continue;
    if (!['done', 'swapped', 'late_logged'].includes(l.status as string)) continue;
    const p = parse(l.payload) ?? {};
    const sets = (Array.isArray(p.sets) ? p.sets : []) as Row[];
    const base = {
      log_id: l.id,
      block_id: l.block_id,
      block_name: block.name,
      date: l.date,
      session_key: l.session_key,
      slot_key: l.slot_key,
      item_id: l.actual_item_id,
      item_name: l.actual_item_id ? (items.get(l.actual_item_id as string) ?? null) : null,
      detail_level: l.detail_level,
    };
    if (l.detail_level === 'sets_only') {
      // Sets-only logs have a count but no set details: one row per set, blank values.
      const n = typeof p.set_count === 'number' ? p.set_count : 0;
      for (let i = 1; i <= n; i++) out.push({ ...base, set_number: i, set_type: 'working' });
      continue;
    }
    sets.forEach((s, i) =>
      out.push({
        ...base,
        set_number: i + 1,
        set_type: s.set_type,
        weight_kg: s.weight_kg,
        reps: s.reps,
        duration_s: s.duration_s,
        distance_m: s.distance_m,
      }),
    );
  }
  return out;
}

/** Latest versions of a versioned table, by the same rules as the app. */
function latest(table: (typeof VERSIONED)[number], rows: Row[]): Row[] {
  if (table === 'day_plans') return rows.filter((r) => r.superseded_by_id === null);
  const like = rows.map((r) => ({
    row: r,
    id: r.id as string,
    blockId: (r.block_id as string) ?? '',
    date: (r.date as string) ?? '',
    sessionKey: (r.session_key as string) ?? '',
    slotKey: (r.slot_key as string | null) ?? null,
    supersedesId: (r.supersedes_id as string | null) ?? null,
    loggedAt: r.logged_at as string,
    deleted: r.deleted === 1,
  }));
  const kept = table === 'slot_logs' ? currentLogs(like) : currentEntries(like);
  const ids = new Set(kept.map((k) => k.id));
  return rows.filter((r) => ids.has(r.id as string));
}

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, '-');

/**
 * Builds the export ZIP (SPEC §9) and stores it for one download. Returns its ID
 * and file name.
 */
export function createExport(
  db: Db,
  deps: { exportDir: string; photoDir: string },
  raw: unknown,
  ctx: ActionContext,
): { id: string; filename: string; bytes: number } {
  const body = parseBody(exportBodySchema, raw);
  const enc = new TextEncoder();
  const files: Zippable = {};
  const add = (name: string, text: string) => (files[name] = enc.encode(text));

  for (const t of PLAIN_TABLES) add(`${t}.csv`, toCsv(columnsOf(db, t), rowsOf(db, t)));
  for (const t of VERSIONED) {
    const cols = columnsOf(db, t);
    let rows = rowsOf(db, t);
    const extra = t === 'slot_logs' ? LOG_EXTRA : [];
    if (t === 'slot_logs') rows = rows.map(flattenLog);
    add(`${t}.csv`, toCsv([...cols, ...extra], latest(t, rows)));
    add(`${t}_history.csv`, toCsv([...cols, ...extra], rows));
    if (t === 'slot_logs') add('sets.csv', toCsv(SET_COLUMNS, setRows(db, latest(t, rows))));
  }

  const taken = new Set<string>();
  for (const b of rowsOf(db, 'blocks')) {
    const { definition, filename } = exportBlock(db, b.id as string, undefined);
    let name = filename;
    if (taken.has(name)) name = filename.replace(/\.json$/, `-${String(b.id).slice(-6)}.json`);
    taken.add(name);
    add(`blocks/${name}`, `${JSON.stringify(definition, null, 2)}\n`);
  }

  let photoCount = 0;
  if (body.include_photos) {
    for (const p of rowsOf(db, 'photos')) {
      if (p.upload_status !== 'uploaded') continue;
      const file = path.join(deps.photoDir, p.path as string);
      if (!fs.existsSync(file)) continue;
      // Already compressed: store without deflating again.
      files[`photos/${safeName(p.path as string)}`] = [fs.readFileSync(file), { level: 0 }];
      photoCount++;
    }
  }
  add(
    'README.txt',
    [
      `rePlan export ${ctx.now.toISOString()} (app ${VERSION})`,
      '',
      "One CSV per table: UTF-8 with BOM, ISO dates, UTC timestamps with each row's time zone.",
      'slot_logs, metric_entries and day_plans hold the latest versions; *_history.csv holds every version.',
      'sets.csv has one row per set of the latest workout logs.',
      'blocks/*.json are the latest revisions in the import format (item names).',
      body.include_photos ? `photos/ has ${photoCount} photos.` : 'Photos are not included.',
      '',
    ].join('\r\n'),
  );

  const zip = zipSync(files, { level: 6, mtime: ctx.now });
  fs.mkdirSync(deps.exportDir, { recursive: true });
  cleanOld(deps.exportDir, ctx.now);
  const id = newId();
  const stamp = ctx.now.toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const filename = `replan-export-${stamp}${body.include_photos ? '-photos' : ''}.zip`;
  fs.writeFileSync(path.join(deps.exportDir, `${id}.zip`), zip);
  writeEvent(db, {
    type: 'export.created',
    entityType: 'export',
    entityId: id,
    payload: {
      include_photos: body.include_photos,
      bytes: zip.length,
      photos: photoCount,
      filename,
    },
    tz: ctx.tz,
    at: ctx.now,
  });
  return { id, filename, bytes: zip.length };
}

/** Exports nobody downloaded within a day are removed. */
function cleanOld(dir: string, now: Date) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    try {
      if (now.getTime() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p);
    } catch {
      // Gone already.
    }
  }
}

const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Reads an export once: the file is deleted as it is handed over (SPEC §9). */
export function takeExport(exportDir: string, id: string): Buffer {
  if (!ID.test(id)) throw new ApiError(404, 'not_found');
  const file = path.join(exportDir, `${id}.zip`);
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    throw new ApiError(404, 'not_found');
  }
  fs.rmSync(file, { force: true });
  return buf;
}
