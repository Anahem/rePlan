import { z } from 'zod';

/** Library item kinds (SPEC §3). */
export const LIBRARY_KINDS = ['exercise', 'product', 'staple'] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export const LIBRARY_SOURCES = ['seed', 'user', 'import'] as const;
export type LibrarySource = (typeof LIBRARY_SOURCES)[number];

export const LOG_TYPES = ['weight_reps', 'bodyweight_reps', 'timed', 'distance_time'] as const;
export type LogType = (typeof LOG_TYPES)[number];

export const MOVEMENT_PATTERNS = [
  'squat',
  'hinge',
  'lunge',
  'horizontal_push',
  'vertical_push',
  'horizontal_pull',
  'vertical_pull',
  'carry',
  'core',
  'isolation',
] as const;
export type MovementPattern = (typeof MOVEMENT_PATTERNS)[number];

/** Version of the `library_items.data` JSON (SPEC §3: JSON columns carry a schema_version). */
export const LIBRARY_DATA_VERSION = 1;

// ---------------------------------------------------------------------------
// Normalising names and tags

/**
 * Name normalisation for matching (SPEC §4 import flow): Unicode NFKC, trim,
 * collapse internal whitespace, lowercase, remove punctuation except `+` and `%`.
 * Punctuation becomes a space so "Push-Up" and "push up" match.
 */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s+%]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A tag: lowercase, spaces as hyphens (SPEC §3, §11). Empty input gives "". */
export function normalizeTag(tag: string): string {
  return tag.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '-').replace(/-+/g, '-');
}

/** Normalised, de-duplicated, sorted tags with empties removed. */
export function normalizeTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map(normalizeTag).filter((t) => t !== ''))].sort();
}

/** Trimmed, de-duplicated aliases (by normalised form), excluding the item's own name. */
export function cleanAliases(aliases: readonly string[], name: string): string[] {
  const seen = new Set([normalizeName(name)]);
  const out: string[] = [];
  for (const raw of aliases) {
    const alias = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const key = normalizeName(alias);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
  }
  return out;
}

// ---------------------------------------------------------------------------
// `library_items.data` by kind (SPEC §3)

const optionalText = z.string().trim().max(500).nullable().default(null);

export const exerciseDataSchema = z.object({
  schema_version: z.literal(LIBRARY_DATA_VERSION).default(LIBRARY_DATA_VERSION),
  log_type: z.enum(LOG_TYPES).default('weight_reps'),
  per_side: z.boolean().default(false),
  primary_muscles: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  secondary_muscles: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  movement_pattern: z.enum(MOVEMENT_PATTERNS).nullable().default(null),
  equipment: optionalText,
  category: optionalText,
  /** free-exercise-db `id`, for seeded items (SPEC §11). */
  seed_id: z.string().optional(),
  /** Fields the user changed on a seeded item; the seed never overwrites them. */
  edited_fields: z.array(z.string()).optional(),
});
export type ExerciseData = z.infer<typeof exerciseDataSchema>;

export const productDataSchema = z.object({
  schema_version: z.literal(LIBRARY_DATA_VERSION).default(LIBRARY_DATA_VERSION),
  brand: optionalText,
  notes: optionalText,
});
export type ProductData = z.infer<typeof productDataSchema>;

export const stapleDataSchema = z.object({
  schema_version: z.literal(LIBRARY_DATA_VERSION).default(LIBRARY_DATA_VERSION),
  unit: optionalText,
  notes: optionalText,
});
export type StapleData = z.infer<typeof stapleDataSchema>;

export const LIBRARY_DATA_SCHEMAS = {
  exercise: exerciseDataSchema,
  product: productDataSchema,
  staple: stapleDataSchema,
} as const;

export type LibraryData = ExerciseData | ProductData | StapleData;

/** Validates `data` for `kind`, filling defaults. Throws a ZodError on bad input. */
export function parseLibraryData(kind: LibraryKind, data: unknown): LibraryData {
  return LIBRARY_DATA_SCHEMAS[kind].parse(data ?? {});
}

// ---------------------------------------------------------------------------
// API shapes

export const libraryItemSchema = z.object({
  id: z.string(),
  kind: z.enum(LIBRARY_KINDS),
  name: z.string(),
  aliases: z.array(z.string()),
  tags: z.array(z.string()),
  source: z.enum(LIBRARY_SOURCES),
  archivedAt: z.string().nullable(),
  mergedIntoId: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LibraryItem = z.infer<typeof libraryItemSchema>;

const itemName = z.string().trim().min(1).max(120);
const tagList = z.array(z.string().max(40)).max(30);
const aliasList = z.array(z.string().max(120)).max(30);

export const libraryCreateBodySchema = z.strictObject({
  /** Client-generated ULID: an idempotency key (SPEC §5.11). */
  id: z
    .string()
    .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  kind: z.enum(LIBRARY_KINDS),
  name: itemName,
  aliases: aliasList.default([]),
  tags: tagList.default([]),
  data: z.record(z.string(), z.unknown()).default({}),
});
export type LibraryCreateBody = z.input<typeof libraryCreateBodySchema>;

export const libraryUpdateBodySchema = z.strictObject({
  name: itemName.optional(),
  aliases: aliasList.optional(),
  tags: tagList.optional(),
  /** Merged over the current data, then validated for the item's kind. */
  data: z.record(z.string(), z.unknown()).optional(),
});
export type LibraryUpdateBody = z.input<typeof libraryUpdateBodySchema>;

export const libraryMergeBodySchema = z.strictObject({
  /** The duplicate, which is archived and points at `targetId`. */
  sourceId: z.string().min(1),
  /** The item that stays. */
  targetId: z.string().min(1),
});

export const libraryListQuerySchema = z.object({
  kind: z.enum(LIBRARY_KINDS).optional(),
  q: z.string().max(120).optional(),
  /** Comma-separated; an item must have all of them. */
  tags: z.string().max(400).optional(),
  archived: z.enum(['exclude', 'include', 'only']).default('exclude'),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});
export type LibraryListQuery = z.input<typeof libraryListQuerySchema>;

export const libraryListResponseSchema = z.object({
  items: z.array(libraryItemSchema),
  total: z.number().int(),
});
export type LibraryListResponse = z.infer<typeof libraryListResponseSchema>;

export const libraryTagCountSchema = z.object({ tag: z.string(), count: z.number().int() });
export type LibraryTagCount = z.infer<typeof libraryTagCountSchema>;

/**
 * Library search score for `q` against an item's name and aliases: 3 exact, 2
 * prefix, 1 every word found, 0 no match. Used to rank search results.
 */
export function searchScore(q: string, name: string, aliases: readonly string[]): number {
  const query = normalizeName(q);
  if (query === '') return 1;
  let best = 0;
  for (const candidate of [name, ...aliases]) {
    const n = normalizeName(candidate);
    if (n === query) return 3;
    if (n.startsWith(query)) best = Math.max(best, 2);
    else if (query.split(' ').every((w) => n.includes(w))) best = Math.max(best, 1);
  }
  return best;
}

/**
 * Follows `mergedIntoId` links to the item that survived merges. Stops on a
 * cycle or a missing link and returns the last item reached.
 */
export function resolveMerged<T extends { id: string; mergedIntoId: string | null }>(
  id: string,
  lookup: (id: string) => T | undefined,
): T | undefined {
  const seen = new Set<string>();
  let item = lookup(id);
  while (item?.mergedIntoId && !seen.has(item.id)) {
    seen.add(item.id);
    const next = lookup(item.mergedIntoId);
    if (!next) break;
    item = next;
  }
  return item;
}
