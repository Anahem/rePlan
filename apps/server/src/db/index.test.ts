import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DB_FILENAME, openDb } from './index.js';
import { settings } from './schema.js';

describe('openDb', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replan-db-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('creates the file in WAL mode and applies migrations idempotently', () => {
    const first = openDb(dir);
    expect(first.$client.pragma('journal_mode', { simple: true })).toBe('wal');
    first.insert(settings).values({ key: 'day_end_hour', value: 3 }).run();
    first.$client.close();

    expect(fs.existsSync(path.join(dir, DB_FILENAME))).toBe(true);

    const second = openDb(dir);
    expect(second.select().from(settings).all()).toEqual([{ key: 'day_end_hour', value: 3 }]);
    second.$client.close();
  });
});
