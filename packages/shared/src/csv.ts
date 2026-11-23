import { z } from 'zod';
import { LIBRARY_KINDS, LOG_TYPES } from './library.js';

/**
 * RFC 4180-style CSV: commas, double-quoted fields with "" escapes, CRLF or LF.
 * A leading BOM is ignored. Blank lines are skipped.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

/** SPEC §4: library CSV columns; lists inside a cell are separated by `;`. */
export const LIBRARY_CSV_COLUMNS = [
  'name',
  'kind',
  'tags',
  'aliases',
  'log_type',
  'per_side',
  'equipment',
  'primary_muscles',
] as const;

const list = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(';')
      .map((x) => x.trim())
      .filter((x) => x !== ''),
  );
const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const libraryCsvRowSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  kind: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v),
    z.enum(LIBRARY_KINDS, { message: 'Kind must be exercise, product or staple' }),
  ),
  tags: list,
  aliases: list,
  log_type: z.preprocess(blankToUndefined, z.enum(LOG_TYPES).optional()),
  per_side: z.preprocess(
    (v) => {
      const s = typeof v === 'string' ? v.trim().toLowerCase() : v;
      if (s === undefined || s === '') return undefined;
      if (['true', 'yes', 'y', '1'].includes(String(s))) return true;
      if (['false', 'no', 'n', '0'].includes(String(s))) return false;
      return s;
    },
    z.boolean({ message: 'per_side must be true or false' }).optional(),
  ),
  equipment: z.preprocess(blankToUndefined, z.string().trim().max(80).optional()),
  primary_muscles: list,
});
export type LibraryCsvRow = z.infer<typeof libraryCsvRowSchema>;

export const csvPreviewRowSchema = z.object({
  /** 1-based line in the file (the header is line 1). */
  line: z.number().int(),
  name: z.string(),
  kind: z.string(),
  status: z.enum(['new', 'exists', 'error']),
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
  existing: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type CsvPreviewRow = z.infer<typeof csvPreviewRowSchema>;

export const csvPreviewSchema = z.object({
  importId: z.string(),
  status: z.enum(['previewed', 'imported', 'rejected']),
  /** File-level problems, e.g. a missing column. */
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
  rows: z.array(csvPreviewRowSchema),
});
export type CsvPreview = z.infer<typeof csvPreviewSchema>;

/** A CSV cell: text as is, numbers and booleans as text, objects as JSON, null as empty. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s =
    typeof v === 'string'
      ? v
      : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint'
        ? String(v)
        : JSON.stringify(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV for Excel and Alteryx (SPEC §9): UTF-8 with a BOM, one header row, CRLF
 * line ends, RFC 4180 quoting.
 */
export function toCsv(
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): string {
  const lines = [columns.map(csvCell).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
