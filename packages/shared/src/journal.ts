import { z } from 'zod';
import { BLOCK_KINDS } from './block.js';
import { slotLogSchema } from './logging.js';

export const ulidSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'Expected a ULID');
const isoDate = z.iso.date();

// ---------------------------------------------------------------------------
// Photos (SPEC §8)

/** Long edge of an uploaded photo, in px (SPEC §8 step 2). */
export const PHOTO_MAX_EDGE = 2560;
/** Long edge of a thumbnail, in px (SPEC §8 step 4). */
export const THUMB_EDGE = 400;
/** Largest upload the server takes, in bytes. */
export const PHOTO_MAX_BYTES = 20 * 1024 * 1024;

/** Coordinates are only ever kept at 2 decimal places, about 1 km (SPEC §8 step 5). */
export function roundCoord(x: number | null | undefined): number | null {
  if (x === null || x === undefined || !Number.isFinite(x)) return null;
  return Math.round(x * 100) / 100;
}

/** What the phone read from the original file, before resizing (SPEC §8 step 1). */
export const photoMetaInputSchema = z.strictObject({
  id: ulidSchema,
  taken_at: z.iso.datetime({ offset: true }).nullable().default(null),
  lat: z.number().min(-90).max(90).nullable().default(null),
  lng: z.number().min(-180).max(180).nullable().default(null),
  camera: z.string().max(120).nullable().default(null),
  lens: z.string().max(120).nullable().default(null),
  original_width: z.number().int().positive().nullable().default(null),
  original_height: z.number().int().positive().nullable().default(null),
});
export type PhotoMetaInput = z.input<typeof photoMetaInputSchema>;

export const photoSchema = z.object({
  id: z.string(),
  postId: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  takenAt: z.string().nullable(),
  latRounded: z.number().nullable(),
  lngRounded: z.number().nullable(),
  uploadStatus: z.enum(['pending', 'uploaded', 'failed']),
  archived: z.boolean(),
  createdAt: z.string(),
});
export type Photo = z.infer<typeof photoSchema>;

export const photoUrl = (id: string) => `/api/photos/${id}`;
export const thumbUrl = (id: string) => `/api/photos/${id}/thumb`;

// ---------------------------------------------------------------------------
// Journal posts (SPEC §8)

const postText = z.string().trim().max(5000);

export const postCreateBodySchema = z
  .strictObject({
    id: ulidSchema,
    block_id: z.string().min(1),
    date: isoDate,
    text: postText.nullable().default(null),
    photos: z.array(photoMetaInputSchema).max(20).default([]),
  })
  .refine((b) => (b.text ?? '') !== '' || b.photos.length > 0, {
    message: 'A post needs text, a photo, or both',
    path: ['text'],
  });
export type PostCreateBody = z.input<typeof postCreateBodySchema>;

export const postEditBodySchema = z.strictObject({ text: postText.nullable() });
export const addPhotosBodySchema = z.strictObject({
  photos: z.array(photoMetaInputSchema).min(1).max(20),
});

export const postSchema = z.object({
  id: z.string(),
  blockId: z.string(),
  blockName: z.string(),
  kind: z.enum(BLOCK_KINDS),
  date: z.string(),
  text: z.string().nullable(),
  createdAt: z.string(),
  tz: z.string(),
  photos: z.array(photoSchema),
});
export type Post = z.infer<typeof postSchema>;

/**
 * Last date a block takes posts on: its end date, or today while it has none.
 * Null when it never started (SPEC §8: start to end, or start to today).
 */
export function postRange(
  block: { status: string; startDate: string | null; endDate: string | null },
  today: string,
): { from: string; to: string } | null {
  if (block.status === 'draft' || !block.startDate) return null;
  const end = block.endDate && block.endDate < today ? block.endDate : today;
  return end < block.startDate ? null : { from: block.startDate, to: end };
}

export function dateInPostRange(
  date: string,
  block: { status: string; startDate: string | null; endDate: string | null },
  today: string,
): boolean {
  const r = postRange(block, today);
  return !!r && r.from <= date && date <= r.to;
}

// ---------------------------------------------------------------------------
// Timeline (SPEC §6)

export const TIMELINE_ONLY = ['posts', 'photos'] as const;

export const timelineQuerySchema = z.object({
  /** Days before this date (exclusive); default the day after today. */
  before: isoDate.optional(),
  days: z.coerce.number().int().min(1).max(60).default(14),
  kind: z.enum(BLOCK_KINDS).optional(),
  block_id: z.string().min(1).optional(),
  only: z.enum(TIMELINE_ONLY).optional(),
});
export type TimelineQuery = z.input<typeof timelineQuerySchema>;

const base = { at: z.string(), date: z.string() };

export const timelineItemSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('log'),
    kind: z.enum(BLOCK_KINDS),
    blockId: z.string(),
    blockName: z.string(),
    sessionName: z.string(),
    slotLabel: z.string().nullable(),
    itemName: z.string().nullable(),
    plannedName: z.string().nullable(),
    log: slotLogSchema,
  }),
  z.object({ ...base, type: z.literal('post'), post: postSchema }),
  z.object({
    ...base,
    type: z.literal('metric'),
    metricId: z.string(),
    metricName: z.string(),
    unit: z.string().nullable(),
    value: z.string(),
    note: z.string().nullable(),
  }),
  z.object({
    ...base,
    type: z.literal('event'),
    eventType: z.string(),
    text: z.string(),
    blockId: z.string().nullable(),
  }),
]);
export type TimelineItem = z.infer<typeof timelineItemSchema>;

export const timelineResponseSchema = z.object({
  days: z.array(z.object({ date: z.string(), items: z.array(timelineItemSchema) })),
  /** Pass as `before` for the next page; null at the start of history. */
  nextBefore: z.string().nullable(),
});
export type TimelineResponse = z.infer<typeof timelineResponseSchema>;

/** Event types the timeline shows as system entries, with their wording. */
export const TIMELINE_EVENTS: Record<string, string> = {
  'block.activated': 'Started',
  'block.paused': 'Paused',
  'block.resumed': 'Resumed',
  'block.archived': 'Archived',
  'block.revised': 'Plan changed',
};
