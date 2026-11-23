import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newId } from '@replan/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, DB_FILENAME, type Db } from '../db/index.js';
import { writeEvent } from '../events.js';
import { backupDb, checkDb } from './backup.js';

let dir: string;
let db: Db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replan-backup-'));
  db = openDb(dir);
});

afterEach(() => {
  db.$client.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('backup and restore check (SPEC §10)', () => {
  it('copies a live database and the copy passes the check', async () => {
    writeEvent(db, { type: 'test.event', entityType: 'test', entityId: newId(), tz: 'UTC' });
    const dest = path.join(dir, 'backups', 'snap.db');
    await backupDb(path.join(dir, DB_FILENAME), dest);
    // Writes after the snapshot don't reach it.
    writeEvent(db, { type: 'test.event', entityType: 'test', tz: 'UTC' });
    const r = checkDb(dest);
    expect(r.ok).toBe(true);
    expect(r.integrity).toEqual(['ok']);
    expect(r.migrations).toBeGreaterThan(0);
    expect(r.counts.events).toBe(1);
    expect(r.lastEventAt).not.toBeNull();
    expect(fs.existsSync(`${dest}.part`)).toBe(false);
  });

  it('fails on a file that is not a database', () => {
    const bad = path.join(dir, 'bad.db');
    fs.writeFileSync(bad, 'not sqlite at all, just text');
    expect(() => checkDb(bad)).toThrow();
  });

  it('fails a database without migrations', () => {
    const empty = path.join(dir, 'empty.db');
    fs.writeFileSync(empty, '');
    expect(checkDb(empty).ok).toBe(false);
  });

  it('refuses a missing source', async () => {
    await expect(backupDb(path.join(dir, 'none.db'), path.join(dir, 'out.db'))).rejects.toThrow(
      /No database/,
    );
  });
});
