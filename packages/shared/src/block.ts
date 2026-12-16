import { z } from 'zod';
import type { LibraryKind } from './library.js';
import { normalizeTag } from './library.js';

/** Block kinds and the library kind their slots use (SPEC §3, §4). */
export const BLOCK_KINDS = ['skincare', 'supplements', 'cycle'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

/** Supplements and cycle blocks share one library list (DECISIONS.md #98). */
export const ITEM_KIND_FOR_BLOCK: Record<BlockKind, LibraryKind> = {
  skincare: 'product',
  supplements: 'supplement',
  cycle: 'supplement',
};

export const BLOCK_STATUSES = ['draft', 'active', 'archived'] as const;
export type BlockStatus = (typeof BLOCK_STATUSES)[number];

export const REVISION_REASONS = ['build', 'import', 'rerun', 'edit', 'default_change'] as const;
export type RevisionReason = (typeof REVISION_REASONS)[number];

/** SPEC §4: the default purpose-tag list (editable in Settings, M9). */
export const DEFAULT_PURPOSE_TAGS = ['barrier repair', 'acne', 'maintenance'] as const;

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const BLOCK_SCHEMA_VERSION = 1;

/**
 * Keys that mean dosage. SPEC §1 and §4: blocks hold the activity, never weights,
 * reps, sets, amounts or macros. Checked anywhere in the JSON, before the schema,
 * so the error names the field rather than just "unknown key". The one exception
 * is a slot's plain-text `dose` (and `dose_steps`), DECISIONS.md #98.
 */
export const DOSAGE_KEYS = [
  'weight',
  'weights',
  'weight_kg',
  'kg',
  'lbs',
  'load',
  'reps',
  'rep',
  'repetitions',
  'sets',
  'set_count',
  'rpe',
  'rir',
  'tempo',
  'amount',
  'amounts',
  'quantity',
  'grams',
  'g',
  'ml',
  'dosage',
  'serving',
  'servings',
  'portion',
  'kcal',
  'calories',
  'macros',
  'protein',
  'carbs',
  'carbohydrates',
  'fat',
  'fats',
] as const;

const key = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'Use lowercase letters, digits, - or _ (max 40)');
/** Tags are normalised (lowercase, hyphens for spaces) rather than refused. */
const tag = z
  .string()
  .max(40)
  .transform(normalizeTag)
  .refine((t) => t !== '', 'Empty tag');
const isoDate = z.iso.date();

/** A slot's dose: free text such as "2 capsules" or "250 mg" (DECISIONS.md #98). */
const doseText = z.string().trim().min(1, 'Dose is empty').max(120);

/** A planned dose change inside a block: from week `from_week` (week 1 = the start date). */
export const doseStepSchema = z.strictObject({
  from_week: z.number().int().min(2).max(104),
  dose: doseText,
});
export type DoseStep = z.infer<typeof doseStepSchema>;

export const slotSchema = z
  .strictObject({
    key,
    label: z.string().trim().min(1).max(80),
    tags: z.array(tag).max(10),
    /** Item name (import/export) or library item ID (stored). */
    default: z.string().trim().min(1).max(120).optional(),
    guidance: z.string().trim().min(1).max(500).optional(),
    /** Dose from the start (week 1). */
    dose: doseText.optional(),
    /** Later doses, in week order. */
    dose_steps: z.array(doseStepSchema).min(1).max(20).optional(),
  })
  .refine((s) => s.default !== undefined || s.guidance !== undefined, {
    message: 'A slot needs a default item, guidance, or both',
    path: ['default'],
  })
  .superRefine((s, ctx) => {
    if (!s.dose_steps) return;
    if (s.dose === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'Give the starting dose before dose changes',
        path: ['dose'],
      });
    }
    s.dose_steps.forEach((step, i) => {
      if (i > 0 && step.from_week <= s.dose_steps![i - 1]!.from_week) {
        ctx.addIssue({
          code: 'custom',
          message: 'Dose changes must be in week order, one per week',
          path: ['dose_steps', i, 'from_week'],
        });
      }
    });
  });
export type Slot = z.infer<typeof slotSchema>;

export const blockSessionSchema = z.strictObject({
  key,
  name: z.string().trim().min(1).max(80),
  slots: z.array(slotSchema).min(1, 'A session needs at least one slot').max(40),
});
export type BlockSession = z.infer<typeof blockSessionSchema>;

/** Sessions of one day; keys must be unique within the day, slot keys within a session. */
const daySessions = z
  .array(blockSessionSchema)
  .max(10)
  .superRefine((sessions, ctx) => {
    const seen = new Set<string>();
    sessions.forEach((s, i) => {
      if (seen.has(s.key)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate session key "${s.key}"`,
          path: [i, 'key'],
        });
      }
      seen.add(s.key);
      const slotKeys = new Set<string>();
      s.slots.forEach((slot, j) => {
        if (slotKeys.has(slot.key)) {
          ctx.addIssue({
            code: 'custom',
            message: `Duplicate slot key "${slot.key}"`,
            path: [i, 'slots', j, 'key'],
          });
        }
        slotKeys.add(slot.key);
      });
    });
  });

export const weeklyScheduleSchema = z.strictObject({
  pattern: z.literal('weekly'),
  days: z.strictObject({
    mon: daySessions,
    tue: daySessions,
    wed: daySessions,
    thu: daySessions,
    fri: daySessions,
    sat: daySessions,
    sun: daySessions,
  }),
});

export const dailyScheduleSchema = z.strictObject({
  pattern: z.literal('daily'),
  sessions: daySessions.refine((s) => s.length > 0, 'A daily schedule needs at least one session'),
});

export const scheduleSchema = z.discriminatedUnion('pattern', [
  weeklyScheduleSchema,
  dailyScheduleSchema,
]);
export type Schedule = z.infer<typeof scheduleSchema>;

export const durationSchema = z.union([
  z.strictObject({ weeks: z.number().int().min(1).max(104) }),
  z.strictObject({ end_date: isoDate }),
  z.strictObject({ open_ended: z.literal(true) }),
]);
export type Duration = z.infer<typeof durationSchema>;

/** SPEC §4 block definition. The same shape is stored, imported and exported. */
export const blockDefinitionSchema = z
  .strictObject({
    schema_version: z.literal(BLOCK_SCHEMA_VERSION),
    kind: z.enum(BLOCK_KINDS),
    name: z.string().trim().min(1).max(120),
    purpose_tag: z.string().trim().min(1).max(40).nullable().optional(),
    duration: durationSchema,
    schedule: scheduleSchema,
    rules: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
  })
  .superRefine((def, ctx) => {
    const days = def.schedule.pattern === 'weekly' ? Object.values(def.schedule.days) : [];
    if (def.schedule.pattern === 'weekly' && days.every((d) => d.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        message: 'A weekly schedule needs at least one session',
        path: ['schedule', 'days'],
      });
    }
  });
export type BlockDefinition = z.infer<typeof blockDefinitionSchema>;
export type BlockDefinitionInput = z.input<typeof blockDefinitionSchema>;

export interface DefinitionIssue {
  /** Dotted JSON path, e.g. `schedule.days.mon.0.slots.1.weight`. */
  path: string;
  message: string;
}

const pathText = (path: readonly PropertyKey[]) => path.map(String).join('.');

/** Finds dosage keys anywhere in a parsed JSON value. */
export function findDosageFields(value: unknown, path: PropertyKey[] = []): DefinitionIssue[] {
  const out: DefinitionIssue[] = [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...findDosageFields(v, [...path, i])));
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const here = [...path, k];
      if ((DOSAGE_KEYS as readonly string[]).includes(k.toLowerCase())) {
        out.push({
          path: pathText(here),
          message: `Blocks never hold dosage (weights, reps, sets, amounts, macros). Remove "${k}"; values are logged, not planned.`,
        });
      }
      out.push(...findDosageFields(v, here));
    }
  }
  return out;
}

export type ValidationResult =
  { ok: true; definition: BlockDefinition } | { ok: false; issues: DefinitionIssue[] };

/** SPEC §4 step 1: validate a parsed definition; every problem comes with its JSON path. */
export function validateDefinition(value: unknown): ValidationResult {
  const dosage = findDosageFields(value);
  if (dosage.length > 0) return { ok: false, issues: dosage };
  const result = blockDefinitionSchema.safeParse(value);
  if (result.success) return { ok: true, definition: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({
      path: pathText(i.path) || '(root)',
      message:
        i.code === 'unrecognized_keys'
          ? `Unknown field${i.keys.length > 1 ? 's' : ''}: ${i.keys.join(', ')}`
          : i.message,
    })),
  };
}

/** Parses JSON text then validates it. Syntax errors are reported at `(root)`. */
export function parseDefinitionText(text: string): ValidationResult & { json?: unknown } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      issues: [{ path: '(root)', message: `Not valid JSON: ${(err as Error).message}` }],
    };
  }
  return { ...validateDefinition(json), json };
}

// ---------------------------------------------------------------------------
// Walking slots

export interface SlotRef {
  /** `mon`…`sun`, or null for a daily pattern. */
  day: Weekday | null;
  sessionIndex: number;
  slotIndex: number;
  session: BlockSession;
  slot: Slot;
  /** JSON path of the slot, e.g. `schedule.days.mon.0.slots.1`. */
  path: string;
}

/** Every slot in definition order. */
export function eachSlot(def: Pick<BlockDefinition, 'schedule'>): SlotRef[] {
  const out: SlotRef[] = [];
  const walk = (day: Weekday | null, sessions: BlockSession[], base: string) => {
    sessions.forEach((session, sessionIndex) =>
      session.slots.forEach((slot, slotIndex) =>
        out.push({
          day,
          sessionIndex,
          slotIndex,
          session,
          slot,
          path: `${base}.${sessionIndex}.slots.${slotIndex}`,
        }),
      ),
    );
  };
  if (def.schedule.pattern === 'weekly') {
    for (const d of WEEKDAYS) walk(d, def.schedule.days[d], `schedule.days.${d}`);
  } else {
    walk(null, def.schedule.sessions, 'schedule.sessions');
  }
  return out;
}

/** A copy of the definition with each slot's `default` replaced (or removed when null). */
export function mapDefaults(
  def: BlockDefinition,
  fn: (value: string, ref: SlotRef) => string | null,
): BlockDefinition {
  const copy = JSON.parse(JSON.stringify(def)) as BlockDefinition;
  for (const ref of eachSlot(copy)) {
    if (ref.slot.default === undefined) continue;
    const next = fn(ref.slot.default, ref);
    if (next === null) delete ref.slot.default;
    else ref.slot.default = next;
  }
  return copy;
}

/** The distinct default values (names or IDs) in definition order. */
export function defaultValues(def: Pick<BlockDefinition, 'schedule'>): string[] {
  return [
    ...new Set(
      eachSlot(def)
        .map((r) => r.slot.default)
        .filter((d): d is string => d !== undefined),
    ),
  ];
}

/**
 * The dose in force on `date` for a block that started on `startDate`: the last step
 * whose week has begun, else the starting dose. Null when the slot has no dose.
 */
export function doseFor(
  slot: Pick<Slot, 'dose' | 'dose_steps'>,
  date: string,
  startDate: string | null,
): string | null {
  if (slot.dose === undefined) return null;
  if (!slot.dose_steps || !startDate || date < startDate) return slot.dose;
  const days = Math.round(
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000,
  );
  const week = Math.floor(days / 7) + 1;
  let dose = slot.dose;
  for (const step of slot.dose_steps) if (step.from_week <= week) dose = step.dose;
  return dose;
}

/** Lowercase-and-hyphen key from a name, e.g. "Upper A" → "upper-a". */
export function keyFromName(name: string, taken: Iterable<string> = []): string {
  const base =
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'item';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------------------------------------------------------------------------
// Dates

/** Adds days to a `YYYY-MM-DD` date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** End date for a block started on `start` (SPEC §4 duration). Null = open-ended. */
export function endDateFor(duration: Duration, start: string): string | null {
  if ('weeks' in duration) return addDays(start, duration.weeks * 7 - 1);
  if ('end_date' in duration) return duration.end_date;
  return null;
}

/**
 * SPEC §5.1 local date: the calendar date in `tz` after subtracting `dayEndHour`
 * hours, so 01:30 with a day end of 3 belongs to the previous day.
 */
export function localDate(instant: Date, tz: string, dayEndHour = 3): string {
  const shifted = new Date(instant.getTime() - dayEndHour * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// ---------------------------------------------------------------------------
// API shapes

/** A pause of one block (SPEC §5.10). */
export const pauseSchema = z.object({
  id: z.string(),
  blockId: z.string(),
  startDate: z.string(),
  /** Null while ongoing. */
  endDate: z.string().nullable(),
  reason: z.string().nullable(),
  extendEnd: z.boolean(),
});
export type Pause = z.infer<typeof pauseSchema>;

export const blockSummarySchema = z.object({
  id: z.string(),
  kind: z.enum(BLOCK_KINDS),
  name: z.string(),
  purposeTag: z.string().nullable(),
  status: z.enum(BLOCK_STATUSES),
  /** Draft waiting to start after this active block. */
  queuedAfterBlockId: z.string().nullable(),
  originBlockId: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  createdAt: z.string(),
  activatedAt: z.string().nullable(),
  archivedAt: z.string().nullable(),
  latestVersion: z.number().int(),
  /** The ongoing or next pause, if any. */
  pause: pauseSchema.nullable().default(null),
});
export type BlockSummary = z.infer<typeof blockSummarySchema>;

export const revisionSummarySchema = z.object({
  id: z.string(),
  version: z.number().int(),
  effectiveFrom: z.string(),
  reason: z.enum(REVISION_REASONS),
  createdAt: z.string(),
});
export type RevisionSummary = z.infer<typeof revisionSummarySchema>;

/** A slot default resolved for display. */
export const resolvedItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  tags: z.array(z.string()),
  archived: z.boolean(),
});
export type ResolvedItem = z.infer<typeof resolvedItemSchema>;

export const blockDetailSchema = blockSummarySchema.extend({
  revisions: z.array(revisionSummarySchema),
  pauses: z.array(pauseSchema).default([]),
  /** Definition of the requested (default latest) revision, defaults as item IDs. */
  definition: z.record(z.string(), z.unknown()),
  version: z.number().int(),
  /** Item ID → item, for every default in `definition`. */
  items: z.record(z.string(), resolvedItemSchema),
});
export type BlockDetail = Omit<z.infer<typeof blockDetailSchema>, 'definition'> & {
  definition: BlockDefinition;
};

export const blockSaveBodySchema = z.strictObject({
  /** Client ULID: idempotency key for creates (SPEC §5.11). */
  id: z
    .string()
    .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
  /** Definition with defaults as library item IDs. Validated with `validateDefinition`. */
  definition: z.unknown(),
});

export const activateBodySchema = z.strictObject({ start_date: isoDate.optional() });
export const rerunBodySchema = z.strictObject({ from: z.enum(['original', 'latest']) });

/** Import preview (SPEC §4 steps 1–5). */
export const importSuggestionSchema = z.object({
  id: z.string(),
  name: z.string(),
  score: z.number(),
});
export const unmatchedNameSchema = z.object({
  name: z.string(),
  /** JSON paths of the slots that use it. */
  paths: z.array(z.string()),
  /** Tags of the first slot that uses it, a starting point for "create new". */
  tags: z.array(z.string()),
  suggestions: z.array(importSuggestionSchema),
});
export type UnmatchedName = z.infer<typeof unmatchedNameSchema>;

export const importPreviewSchema = z.object({
  importId: z.string(),
  status: z.enum(['previewed', 'imported', 'rejected']),
  valid: z.boolean(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })),
  warnings: z.array(z.object({ path: z.string(), message: z.string() })),
  unmatched: z.array(unmatchedNameSchema),
  /** The parsed definition with names (valid imports only). */
  definition: z.record(z.string(), z.unknown()).nullable(),
  /** Name → matched item, for names found in the library. */
  matched: z.record(z.string(), resolvedItemSchema),
});
export type ImportPreview = Omit<z.infer<typeof importPreviewSchema>, 'definition'> & {
  definition: BlockDefinition | null;
};

export const importFixSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('map'), itemId: z.string().min(1) }),
  z.strictObject({
    action: z.literal('create'),
    tags: z.array(z.string().max(40)).max(30).default([]),
  }),
]);
export type ImportFix = z.input<typeof importFixSchema>;

export const importConfirmBodySchema = z.strictObject({
  /** Original (unmatched) name → how to resolve it. */
  fixes: z.record(z.string(), importFixSchema).default({}),
});
