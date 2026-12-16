import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../db/index.js';
import { pruneOrphanPhotos } from './prune-photos.js';

describe('pruneOrphanPhotos (DECISIONS.md #95)', () => {
  let dir: string;
  let db: Db;
  const touch = (rel: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), 'x');
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replan-prune-'));
    db = openDb(':memory:');
    const T = '2026-12-01T10:00:00.000Z';
    db.$client.exec(`
      INSERT INTO blocks (id, kind, name, status, created_at) VALUES ('b', 'skincare', 'B', 'active', '${T}');
      INSERT INTO journal_posts (id, block_id, date, created_at, tz) VALUES ('p', 'b', '2026-12-01', '${T}', 'UTC');
      INSERT INTO photos (id, post_id, path, thumb_path, created_at)
        VALUES ('ph', 'p', '2026/12/keep.jpg', '2026/12/keep.thumb.jpg', '${T}');
    `);
    touch('2026/12/keep.jpg');
    touch('2026/12/keep.thumb.jpg');
    touch('2026/11/gone.jpg');
    touch('2026/11/gone.thumb.jpg');
    touch('notes.txt');
  });
  afterEach(() => {
    db.$client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists files no photo row points at, and deletes them only without --dry-run', () => {
    const dry = pruneOrphanPhotos(db, dir, { dryRun: true });
    expect(dry).toEqual({
      removed: [path.normalize('2026/11/gone.jpg'), path.normalize('2026/11/gone.thumb.jpg')],
      kept: 2,
    });
    expect(fs.existsSync(path.join(dir, '2026/11/gone.jpg'))).toBe(true);

    expect(pruneOrphanPhotos(db, dir).removed).toHaveLength(2);
    expect(fs.existsSync(path.join(dir, '2026/11/gone.jpg'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '2026/12/keep.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'notes.txt'))).toBe(true);
  });
});
