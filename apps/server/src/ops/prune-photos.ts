import fs from 'node:fs';
import path from 'node:path';
import type { Conn } from '../db/index.js';
import { photos } from '../db/schema.js';

/**
 * Photo files that no `photos` row points at, such as the files of journal posts
 * on the deleted workout and diet blocks (DECISIONS.md #95). Only `.jpg` files
 * under the photo folder are considered. With `dryRun` nothing is deleted.
 */
export function pruneOrphanPhotos(
  db: Conn,
  photoDir: string,
  opts: { dryRun?: boolean } = {},
): { removed: string[]; kept: number } {
  const known = new Set<string>();
  for (const p of db.select({ path: photos.path, thumb: photos.thumbPath }).from(photos).all()) {
    known.add(path.normalize(p.path));
    if (p.thumb) known.add(path.normalize(p.thumb));
  }
  const removed: string[] = [];
  let kept = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.jpg')) {
        const rel = path.normalize(path.relative(photoDir, full));
        if (known.has(rel)) kept++;
        else {
          removed.push(rel);
          if (!opts.dryRun) fs.rmSync(full);
        }
      }
    }
  };
  walk(photoDir);
  return { removed: removed.sort(), kept };
}
