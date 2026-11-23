import {
  TIMELINE_EVENTS,
  addDays,
  currentEntries,
  currentLogs,
  eachSlot,
  formatMetricValue,
  localDate,
  timelineQuerySchema,
  type BlockDefinition,
  type TimelineItem,
  type TimelineResponse,
} from '@replan/shared';
import { and, desc, gte, inArray, lt, min } from 'drizzle-orm';
import type { Conn } from '../db/index.js';
import {
  blockRevisions,
  blocks,
  events,
  journalPosts,
  libraryItems,
  metricDefinitions,
  metricEntries,
  slotLogs,
} from '../db/schema.js';
import { parseBody } from '../errors.js';
import type { ActionContext } from '../library/service.js';
import { todayFor } from '../blocks/service.js';
import { toPosts } from '../journal/service.js';
import { toLog } from '../logs/service.js';
import { getSetting } from '../settings.js';

/** Session and slot names from the block's latest revision. */
function labelsFor(db: Conn, blockIds: string[]) {
  const sessions = new Map<string, string>();
  const slots = new Map<string, string>();
  if (!blockIds.length) return { sessions, slots };
  const revs = db
    .select()
    .from(blockRevisions)
    .where(inArray(blockRevisions.blockId, blockIds))
    .orderBy(blockRevisions.version)
    .all();
  for (const r of revs) {
    for (const ref of eachSlot(r.definition as BlockDefinition)) {
      sessions.set(`${r.blockId}|${ref.session.key}`, ref.session.name);
      slots.set(`${r.blockId}|${ref.session.key}|${ref.slot.key}`, ref.slot.label);
    }
  }
  return { sessions, slots };
}

/**
 * The timeline (SPEC §6): logs, journal posts, metric entries and block events,
 * newest first, for `days` days before `before`. Missed and paused rows stay on
 * Today's plan-vs-actual view.
 */
export function timeline(db: Conn, rawQuery: unknown, ctx: ActionContext): TimelineResponse {
  const q = parseBody(timelineQuerySchema, rawQuery);
  const today = todayFor(db, ctx);
  const dayEnd = getSetting(db, 'day_end_hour');
  const before = q.before ?? addDays(today, 1);
  const from = addDays(before, -q.days);
  const blockFilter = !!(q.kind || q.block_id);

  const blockRows = db.select().from(blocks).all();
  const byBlock = new Map(blockRows.map((b) => [b.id, b]));
  const wanted = (blockId: string | null) => {
    if (!blockId) return !blockFilter;
    const b = byBlock.get(blockId);
    if (!b) return false;
    if (q.kind && b.kind !== q.kind) return false;
    if (q.block_id && b.id !== q.block_id) return false;
    return true;
  };

  const items: TimelineItem[] = [];

  // Journal posts (and the photos-only filter).
  const postRows = db
    .select()
    .from(journalPosts)
    .where(and(gte(journalPosts.date, from), lt(journalPosts.date, before)))
    .all()
    .filter((p) => wanted(p.blockId));
  for (const post of toPosts(db, postRows)) {
    if (q.only === 'photos' && post.photos.length === 0) continue;
    items.push({ type: 'post', at: post.createdAt, date: post.date, post });
  }

  if (!q.only) {
    // Logs: current versions, without the rows the day close wrote.
    const logRows = db
      .select()
      .from(slotLogs)
      .where(and(gte(slotLogs.date, from), lt(slotLogs.date, before)))
      .all()
      .filter((l) => wanted(l.blockId));
    const logs = currentLogs(logRows).filter((l) => l.status !== 'missed' && l.status !== 'paused');
    const itemIds = [
      ...new Set(
        logs.flatMap((l) => [l.actualItemId, l.plannedItemId]).filter((x): x is string => !!x),
      ),
    ];
    const names = new Map(
      (itemIds.length
        ? db
            .select({ id: libraryItems.id, name: libraryItems.name })
            .from(libraryItems)
            .where(inArray(libraryItems.id, itemIds))
            .all()
        : []
      ).map((i) => [i.id, i.name]),
    );
    const labels = labelsFor(db, [...new Set(logs.map((l) => l.blockId))]);
    for (const l of logs) {
      const b = byBlock.get(l.blockId)!;
      items.push({
        type: 'log',
        at: l.loggedAt,
        date: l.date,
        kind: b.kind,
        blockId: b.id,
        blockName: b.name,
        sessionName: l.slotKey
          ? (labels.sessions.get(`${l.blockId}|${l.sessionKey}`) ?? l.sessionKey)
          : (l.extraSessionName ?? 'Extra session'),
        slotLabel: l.slotKey
          ? (labels.slots.get(`${l.blockId}|${l.sessionKey}|${l.slotKey}`) ?? l.slotKey)
          : null,
        itemName: l.actualItemId ? (names.get(l.actualItemId) ?? null) : null,
        plannedName: l.plannedItemId ? (names.get(l.plannedItemId) ?? null) : null,
        log: toLog(l),
      });
    }

    // Block events.
    const evRows = db
      .select()
      .from(events)
      .where(
        and(
          inArray(events.type, Object.keys(TIMELINE_EVENTS)),
          // The local date can be a day before the UTC one; filter exactly below.
          gte(events.at, `${addDays(from, -1)}T00:00:00.000Z`),
          lt(events.at, `${addDays(before, 1)}T23:59:59.999Z`),
        ),
      )
      .orderBy(desc(events.at))
      .all();
    for (const e of evRows) {
      const date = localDate(new Date(e.at), e.tz, dayEnd);
      if (date < from || date >= before || !wanted(e.entityId)) continue;
      const b = e.entityId ? byBlock.get(e.entityId) : undefined;
      const payload = (e.payload ?? {}) as Record<string, unknown>;
      let text = `${TIMELINE_EVENTS[e.type]}: ${b?.name ?? 'block'}`;
      if (e.type === 'block.paused' && typeof payload.reason === 'string' && payload.reason) {
        text += ` (${payload.reason})`;
      }
      if (e.type === 'block.revised' && typeof payload.version === 'number') {
        text += ` (v${payload.version})`;
      }
      items.push({ type: 'event', at: e.at, date, eventType: e.type, text, blockId: e.entityId });
    }

    // Metrics are outside blocks, so a block or kind filter leaves them out.
    if (!blockFilter) {
      const defs = new Map(
        db
          .select()
          .from(metricDefinitions)
          .all()
          .map((m) => [m.id, m]),
      );
      for (const e of currentEntries(db.select().from(metricEntries).all())) {
        const def = defs.get(e.metricId);
        if (!def) continue;
        const date = localDate(new Date(e.loggedAt), e.tz, dayEnd);
        if (date < from || date >= before) continue;
        items.push({
          type: 'metric',
          at: e.loggedAt,
          date,
          metricId: def.id,
          metricName: def.name,
          unit: def.unit,
          value: formatMetricValue(def, e),
          note: e.note,
        });
      }
    }
  }

  const byDate = new Map<string, TimelineItem[]>();
  for (const it of items) byDate.set(it.date, [...(byDate.get(it.date) ?? []), it]);
  const days = [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([date, list]) => ({
      date,
      items: list.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)),
    }));

  return { days, nextBefore: from > earliestDate(db, dayEnd) ? from : null };
}

/** The first date anything can appear on the timeline. */
function earliestDate(db: Conn, dayEnd: number): string {
  const candidates = [
    db
      .select({ d: min(blocks.startDate) })
      .from(blocks)
      .get()?.d,
    db
      .select({ d: min(slotLogs.date) })
      .from(slotLogs)
      .get()?.d,
    db
      .select({ d: min(journalPosts.date) })
      .from(journalPosts)
      .get()?.d,
    db
      .select({ d: min(events.at) })
      .from(events)
      .where(inArray(events.type, Object.keys(TIMELINE_EVENTS)))
      .get()
      ?.d?.slice(0, 10),
    ...db
      .select({ at: metricEntries.loggedAt, tz: metricEntries.tz })
      .from(metricEntries)
      .orderBy(metricEntries.loggedAt)
      .limit(1)
      .all()
      .map((e) => localDate(new Date(e.at), e.tz, dayEnd)),
  ].filter((d): d is string => !!d);
  return candidates.sort()[0] ?? '9999-12-31';
}
