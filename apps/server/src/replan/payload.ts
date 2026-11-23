import fs from 'node:fs/promises';
import {
  ITEM_KIND_FOR_BLOCK,
  MAX_ALTERNATIVES,
  MAX_REPLAN_PHOTOS,
  REPLAN_LOOKAHEAD_DAYS,
  REPLAN_LOOKBACK_DAYS,
  REPLAN_PHOTO_EDGE,
  addDays,
  currentLogs,
  logPayloadSchema,
  mapDefaults,
  normalizeName,
  type BlockDefinition,
  type CandidateItem,
  type DayPlan,
  type EstimateTarget,
  type LogPayload,
  type PendingItem,
} from '@replan/shared';
import { and, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import sharp from 'sharp';
import { blockPauseRows, latestRevision, type BlockRow } from '../blocks/service.js';
import type { Conn } from '../db/index.js';
import { journalPosts, libraryItems, photos, slotLogs } from '../db/schema.js';
import type { ActionContext } from '../library/service.js';
import { planFor } from '../logs/plans.js';
import { getSetting } from '../settings.js';

type ItemRow = typeof libraryItems.$inferSelect;
type LogRow = typeof slotLogs.$inferSelect;

/** Library items of a block's kind, for names, alternatives and swap matching. */
export class ItemIndex {
  readonly byId = new Map<string, ItemRow>();
  private readonly byName = new Map<string, ItemRow>();

  constructor(db: Conn, kind: BlockRow['kind']) {
    const rows = db
      .select()
      .from(libraryItems)
      .where(eq(libraryItems.kind, ITEM_KIND_FOR_BLOCK[kind]))
      .all();
    for (const r of rows) this.byId.set(r.id, r);
    // Names first, then aliases, so an alias never shadows another item's name.
    for (const r of rows) if (!r.mergedIntoId) this.byName.set(normalizeName(r.name), r);
    for (const r of rows) {
      if (r.mergedIntoId) continue;
      for (const a of r.aliases) {
        const k = normalizeName(a);
        if (!this.byName.has(k)) this.byName.set(k, r);
      }
    }
  }

  name = (id: string): string => this.byId.get(id)?.name ?? id;

  find = (name: string): CandidateItem | null => {
    const r = this.byName.get(normalizeName(name));
    return r ? { id: r.id, name: r.name, tags: r.tags, archived: r.archivedAt !== null } : null;
  };

  /** Non-archived items with all the tags (SPEC §5.8), by name, capped. */
  allowed(tags: readonly string[], limit = MAX_ALTERNATIVES): ItemRow[] {
    return [...this.byId.values()]
      .filter((r) => !r.mergedIntoId && !r.archivedAt && tags.every((t) => r.tags.includes(t)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit);
  }
}

/** "3×10 @ 80 kg, 1×8 @ 85 kg", "4 sets", or the meal text. */
export function setSummary(kind: BlockRow['kind'], log: LogRow): string | null {
  const p = logPayloadSchema.safeParse(log.payload);
  if (!p.success) return null;
  const payload: LogPayload = p.data;
  if (kind !== 'workout') return payload.text ?? payload.notes ?? null;
  if (log.detailLevel === 'sets_only')
    return payload.set_count ? `${payload.set_count} sets` : null;
  const parts: { text: string; n: number }[] = [];
  for (const s of payload.sets) {
    if (s.set_type === 'warmup') continue;
    const bits = [
      s.reps != null ? `${s.reps}` : null,
      s.duration_s != null ? `${s.duration_s} s` : null,
      s.distance_m != null ? `${s.distance_m} m` : null,
    ].filter(Boolean);
    let text = bits.join(' / ') || 'set';
    if (s.weight_kg != null) text += ` @ ${s.weight_kg} kg`;
    const last = parts.at(-1);
    if (last && last.text === text) last.n++;
    else parts.push({ text, n: 1 });
  }
  return parts.map((x) => `${x.n}×${x.text}`).join(', ') || null;
}

function planView(plan: DayPlan | null, items: ItemIndex) {
  return (plan?.sessions ?? []).map((s) => ({
    session_key: s.key,
    session: s.name,
    ...(s.moved_from ? { moved_from: s.moved_from } : {}),
    slots: s.slots.map((slot) => ({
      slot_key: slot.key,
      label: slot.label,
      item: slot.item_id ? items.name(slot.item_id) : null,
      guidance: slot.guidance,
      ...(slot.moved_from ? { moved_from: slot.moved_from } : {}),
    })),
  }));
}

/** Logs of a block between two dates, current versions only. */
export function blockLogsBetween(db: Conn, blockId: string, from: string, to: string): LogRow[] {
  return currentLogs(
    db
      .select()
      .from(slotLogs)
      .where(and(eq(slotLogs.blockId, blockId), gte(slotLogs.date, from), lte(slotLogs.date, to)))
      .all(),
  );
}

export interface BlockPayloadInput {
  block: BlockRow;
  pending: PendingItem[];
  estimates: EstimateTarget[];
  /** First date of the pending window, for photos. */
  sinceDate: string | null;
}

/** The SPEC §7 payload for one block. Photo IDs are returned to load separately. */
export function blockPayload(
  db: Conn,
  { block, pending, estimates, sinceDate }: BlockPayloadInput,
  today: string,
  ctx: ActionContext,
) {
  const items = new ItemIndex(db, block.kind);
  const def = latestRevision(db, block.id).definition as unknown as BlockDefinition;
  const named = mapDefaults(def, (id) => items.name(id));

  const plans: { date: string; sessions: ReturnType<typeof planView> }[] = [];
  const allowed = new Map<string, string[]>();
  const todayLogs = new Map(
    blockLogsBetween(db, block.id, today, today)
      .filter((l) => l.slotKey)
      .map((l) => [`${l.sessionKey}|${l.slotKey}`, l.status]),
  );
  for (let i = 0; i <= REPLAN_LOOKAHEAD_DAYS; i++) {
    const date = addDays(today, i);
    if (block.endDate && date > block.endDate) break;
    if (block.startDate && date < block.startDate) continue;
    const plan = planFor(db, block, date, ctx);
    const view = planView(plan, items);
    if (date === today) {
      for (const s of view) {
        for (const slot of s.slots) {
          const st = todayLogs.get(`${s.session_key}|${slot.slot_key}`);
          if (st) Object.assign(slot, { logged_today: st });
        }
      }
    }
    plans.push({ date, sessions: view });
    for (const s of plan?.sessions ?? []) {
      for (const slot of s.slots) {
        const key = `${s.key}/${slot.key}`;
        if (!allowed.has(key))
          allowed.set(
            key,
            items.allowed(slot.tags).map((r) => r.name),
          );
      }
    }
  }

  const actuals = blockLogsBetween(db, block.id, addDays(today, -REPLAN_LOOKBACK_DAYS), today)
    .sort((a, b) =>
      a.date === b.date ? (a.loggedAt < b.loggedAt ? -1 : 1) : a.date < b.date ? -1 : 1,
    )
    .map((l) => ({
      date: l.date,
      session_key: l.sessionKey,
      slot_key: l.slotKey,
      ...(l.extraSessionName ? { extra_session: l.extraSessionName } : {}),
      status: l.status,
      planned: l.plannedItemId ? items.name(l.plannedItemId) : null,
      actual: l.actualItemId ? items.name(l.actualItemId) : null,
      summary: setSummary(block.kind, l),
      ...(l.aiEstimate ? { estimate: l.aiEstimate } : {}),
    }));

  const photoIds =
    block.kind === 'diet'
      ? db
          .select({ id: photos.id })
          .from(photos)
          .innerJoin(journalPosts, eq(photos.postId, journalPosts.id))
          .where(
            and(
              eq(journalPosts.blockId, block.id),
              gte(journalPosts.date, sinceDate ?? addDays(today, -REPLAN_LOOKBACK_DAYS)),
              eq(photos.uploadStatus, 'uploaded'),
              isNull(photos.archivedAt),
            ),
          )
          .orderBy(desc(photos.createdAt))
          .limit(MAX_REPLAN_PHOTOS)
          .all()
          .map((p) => p.id)
      : [];

  return {
    payload: {
      block_id: block.id,
      kind: block.kind,
      name: block.name,
      purpose_tag: block.purposeTag,
      start_date: block.startDate,
      end_date: block.endDate,
      rules: named.rules,
      definition: named,
      pauses: blockPauseRows(db, block.id).map((p) => ({
        start_date: p.startDate,
        end_date: p.endDate,
        reason: p.reason,
      })),
      day_plans: plans,
      actuals,
      pending_changes: pending.map((p) => ({ type: p.type, date: p.date, text: p.text })),
      allowed_alternatives: Object.fromEntries(allowed),
      ...(block.kind === 'diet'
        ? {
            meals_to_estimate: estimates.map((e) => ({
              log_id: e.logId,
              date: e.date,
              session: e.sessionName,
              slot: e.slotLabel,
              text: e.text,
            })),
            photo_ids: photoIds,
          }
        : {}),
    },
    photoIds,
  };
}

/** The request header: today, time zone and day end (SPEC §7). */
export function payloadHeader(db: Conn, today: string, tz: string) {
  return { today, time_zone: tz, day_end_hour: getSetting(db, 'day_end_hour') };
}

/** Photos as 1024 px JPEGs without metadata (sharp drops it unless asked). */
export async function loadPhotos(
  db: Conn,
  photoDir: string,
  ids: string[],
): Promise<{ mediaType: 'image/jpeg'; data: string }[]> {
  if (!ids.length) return [];
  const rows = db.select().from(photos).where(inArray(photos.id, ids)).all();
  const out: { mediaType: 'image/jpeg'; data: string }[] = [];
  for (const row of rows) {
    try {
      const buf = await fs.readFile(`${photoDir}/${row.path}`);
      const small = await sharp(buf)
        .resize(REPLAN_PHOTO_EDGE, REPLAN_PHOTO_EDGE, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      out.push({ mediaType: 'image/jpeg', data: small.toString('base64') });
    } catch {
      // A missing file leaves the photo out; the meal text still goes.
    }
  }
  return out;
}
