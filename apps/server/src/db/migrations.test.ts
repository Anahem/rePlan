import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, openDb } from './index.js';

/** A copy of the migrations folder that stops after `count` migrations. */
function migrationsUpTo(dir: string, count: number): string {
  const out = path.join(dir, 'drizzle');
  fs.cpSync(MIGRATIONS_DIR, out, { recursive: true });
  const journalFile = path.join(out, 'meta', '_journal.json');
  const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8')) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, count);
  fs.writeFileSync(journalFile, JSON.stringify(journal));
  return out;
}

const T = '2026-12-01T10:00:00.000Z';

describe('migrations 0005–0008: Replan, workout, diet and reminders removed (DECISIONS.md #94–#96, #98)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replan-mig-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('deletes workout and diet rows, keeps skincare and metrics, and leaves no broken references', () => {
    const old = openDb(path.join(dir, 'data'), migrationsUpTo(dir, 5)); // through 0004
    const run = (sql: string, ...args: unknown[]) => old.$client.prepare(sql).run(...args);
    const item = (id: string, kind: string, source = 'user', merged: string | null = null) =>
      run(
        `INSERT INTO library_items (id, kind, name, source, merged_into_id, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
        id,
        kind,
        id,
        source,
        merged,
        T,
        T,
      );
    item('ex1', 'exercise', 'seed');
    item('ex2', 'exercise', 'user', 'ex1');
    item('st1', 'staple');
    item('pr1', 'product');
    item('pr2', 'product', 'seed');

    const block = (id: string, kind: string, queuedAfter: string | null = null) => {
      run(
        `INSERT INTO blocks (id, kind, name, status, queued_after_block_id, created_at)
         VALUES (?, ?, ?, 'active', ?, ?)`,
        id,
        kind,
        id,
        queuedAfter,
        T,
      );
      run(
        `INSERT INTO block_revisions (id, block_id, version, effective_from, reason, definition, created_at)
         VALUES (?, ?, 1, '2026-12-01', 'build', '{}', ?)`,
        `rev-${id}`,
        id,
        T,
      );
      run(
        `INSERT INTO day_plans (id, block_id, date, revision_id, plan, source, created_at)
         VALUES (?, ?, '2026-12-01', ?, '{}', 'block', ?)`,
        `plan-${id}`,
        id,
        `rev-${id}`,
        T,
      );
      run(
        `INSERT INTO block_pauses (id, block_id, start_date, created_at) VALUES (?, ?, '2026-12-02', ?)`,
        `pause-${id}`,
        id,
        T,
      );
      run(
        `INSERT INTO journal_posts (id, block_id, date, text, created_at, tz)
         VALUES (?, ?, '2026-12-01', 'x', ?, 'UTC')`,
        `post-${id}`,
        id,
        T,
      );
      run(
        `INSERT INTO photos (id, post_id, path, created_at) VALUES (?, ?, ?, ?)`,
        `photo-${id}`,
        `post-${id}`,
        `2026/12/photo-${id}.jpg`,
        T,
      );
      run(
        `INSERT INTO events (id, at, tz, type, entity_type, entity_id, payload)
         VALUES (?, ?, 'UTC', 'block.created', 'block', ?, '{}')`,
        `ev-${id}`,
        T,
        id,
      );
    };
    block('wk', 'workout');
    block('dt', 'diet');
    block('sk', 'skincare', 'wk');

    const log = (id: string, blockId: string, itemId: string, payload: string) =>
      run(
        `INSERT INTO slot_logs (id, block_id, date, session_key, slot_key, planned_item_id, actual_item_id,
           status, detail_level, payload, value_source, logged_at, tz)
         VALUES (?, ?, '2026-12-01', 's', 'a', ?, ?, 'done', 'full', ?, 'manual', ?, 'UTC')`,
        id,
        blockId,
        itemId,
        itemId,
        payload,
        T,
      );
    log('log-wk', 'wk', 'ex1', '{"schema_version":1,"sets":[{"reps":5}]}');
    log('log-dt', 'dt', 'st1', '{"schema_version":1,"text":"oats"}');
    log('log-sk', 'sk', 'pr1', '{"schema_version":1,"notes":"fine","sets":[]}');
    run(
      `INSERT INTO swap_prompts (id, block_id, session_key, slot_key, item_id, trigger, count, created_at)
       VALUES ('sp-wk', 'wk', 's', 'a', 'ex2', 'total', 3, ?)`,
      T,
    );
    run(
      `INSERT INTO events (id, at, tz, type, entity_type, entity_id, payload)
       VALUES ('ev-log', ?, 'UTC', 'log.created', 'slot_log', 'log-wk', '{"block_id":"wk"}'),
              ('ev-ex', ?, 'UTC', 'library.created', 'library_item', 'ex1', '{}'),
              ('ev-rp', ?, 'UTC', 'replan.requested', 'replan_request', 'r1', '{}')`,
      T,
      T,
      T,
    );
    run(
      `INSERT INTO imports (id, kind, raw, status, created_at)
       VALUES ('imp-wk', 'block', '{"kind":"workout"}', 'confirmed', ?),
              ('imp-sk', 'block', '{"kind":"skincare"}', 'confirmed', ?)`,
      T,
      T,
    );
    run(
      `INSERT INTO settings (key, value) VALUES
         ('swap_prompts', '{"workout":{"mode":"total","threshold":3},"diet":{"mode":"total","threshold":3},"skincare":{"mode":"consecutive","threshold":3}}'),
         ('notifications', '{"workout":{"on":true},"meals":[],"skincare_am":{"on":true}}'),
         ('push.vapid', '{"publicKey":"x","privateKey":"y"}'),
         ('day_end_hour', '4'),
         ('block_end_reminder_days', '7')`,
    );
    run(
      `INSERT INTO metric_definitions (id, name, value_kind, reminder, created_at)
       VALUES ('m1', 'Weight', 'number', '{"type":"daily","time":"07:30"}', ?)`,
      T,
    );
    old.$client.close();

    const db = openDb(path.join(dir, 'data')); // runs 0005 to 0007
    const all = (sql: string) => db.$client.prepare(sql).all() as Record<string, unknown>[];
    const ids = (table: string) => all(`SELECT id FROM ${table} ORDER BY id`).map((r) => r.id);

    expect(ids('blocks')).toEqual(['sk']);
    expect(all(`SELECT queued_after_block_id AS q FROM blocks`)).toEqual([{ q: null }]);
    expect(ids('block_revisions')).toEqual(['rev-sk']);
    expect(ids('day_plans')).toEqual(['plan-sk']);
    expect(ids('block_pauses')).toEqual(['pause-sk']);
    expect(ids('journal_posts')).toEqual(['post-sk']);
    expect(ids('photos')).toEqual(['photo-sk']);
    expect(ids('slot_logs')).toEqual(['log-sk']);
    expect(ids('swap_prompts')).toEqual([]);
    expect(ids('library_items')).toEqual(['pr1', 'pr2']);
    expect(all(`SELECT DISTINCT source FROM library_items`)).toEqual([{ source: 'user' }]);
    expect(ids('events')).toEqual(['ev-sk']);
    expect(ids('imports')).toEqual(['imp-sk']);
    expect(ids('metric_definitions')).toEqual(['m1']);
    expect(JSON.parse(all(`SELECT payload FROM slot_logs`)[0]!.payload as string)).toEqual({
      schema_version: 1,
      notes: 'fine',
    });
    const setting = (key: string) =>
      JSON.parse(
        (
          db.$client.prepare('SELECT value FROM settings WHERE key = ?').get(key) as {
            value: string;
          }
        ).value,
      );
    expect(setting('swap_prompts')).toEqual({ skincare: { mode: 'consecutive', threshold: 3 } });
    expect(all(`SELECT key FROM settings ORDER BY key`).map((r) => r.key)).toEqual([
      'day_end_hour',
      'swap_prompts',
    ]);

    const cols = (table: string) => all(`PRAGMA table_info(${table})`).map((c) => c.name as string);
    expect(cols('slot_logs')).not.toContain('detail_level');
    expect(cols('metric_definitions')).not.toContain('reminder');
    expect(cols('blocks')).not.toContain('lock_through');
    expect(cols('day_plans')).not.toContain('source');
    expect(all(`SELECT name FROM sqlite_master WHERE name LIKE 'replan_%'`)).toEqual([]);
    expect(all('PRAGMA foreign_key_check')).toEqual([]);
    expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
    db.$client.close();
  });
});
