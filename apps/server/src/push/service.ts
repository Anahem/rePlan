import {
  REMINDER_KIND,
  currentEntries,
  isDue,
  isMetricDue,
  localDate,
  metricReminderSchema,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  sessionMatches,
  wallClock,
  type PushMessage,
  type PushSubscriptionJson,
  type ReminderName,
  type TodayBlock,
} from '@replan/shared';
import { gte, isNull } from 'drizzle-orm';
import webpush from 'web-push';
import type { Config } from '../config.js';
import type { Conn, Db } from '../db/index.js';
import { metricDefinitions, metricEntries } from '../db/schema.js';
import { parseBody } from '../errors.js';
import { writeEvent } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { todayView } from '../logs/service.js';
import { getSetting, getState, setState } from '../settings.js';

// Web Push (SPEC §6). Keys, subscriptions and what was sent live in `settings`
// under `push.*`, which the export leaves out (DECISIONS.md #85).

export interface Vapid {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export type SendResult = 'sent' | 'gone' | 'failed';

/** Delivers one message to one browser. Tests use a fake. */
export interface PushSender {
  send(sub: PushSubscriptionJson, msg: PushMessage, vapid: Vapid): Promise<SendResult>;
}

/** Reminders go stale: the push service drops them after four hours. */
const TTL_SECONDS = 4 * 60 * 60;

export const webPushSender: PushSender = {
  async send(sub, msg, vapid) {
    try {
      await webpush.sendNotification(sub, JSON.stringify(msg), {
        vapidDetails: vapid,
        TTL: TTL_SECONDS,
        ...(msg.tag ? { topic: msg.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) } : {}),
      });
      return 'sent';
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      return status === 404 || status === 410 ? 'gone' : 'failed';
    }
  },
};

const VAPID_KEY = 'push.vapid';
const SUBS_KEY = 'push.subscriptions';
const SENT_KEY = 'push.sent';
const BLOCK_END_KEY = 'push.block_end';

interface StoredSub extends PushSubscriptionJson {
  createdAt: string;
}

/** The VAPID key pair, made on first use. */
export function vapidKeys(db: Conn, config: Pick<Config, 'ORIGIN'>): Vapid {
  let keys = getState<{ publicKey: string; privateKey: string } | null>(db, VAPID_KEY, null);
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    setState(db, VAPID_KEY, keys);
  }
  const subject = config.ORIGIN.startsWith('https://')
    ? config.ORIGIN
    : 'mailto:replan@localhost.invalid';
  return { ...keys, subject };
}

export function subscriptions(db: Conn): StoredSub[] {
  return getState<StoredSub[]>(db, SUBS_KEY, []);
}

const host = (endpoint: string) => {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'unknown';
  }
};

/** Adds or refreshes this browser's subscription. */
export function subscribe(db: Db, raw: unknown, ctx: ActionContext): { devices: number } {
  const sub = parseBody(pushSubscriptionSchema, raw);
  return db.transaction((tx) => {
    const others = subscriptions(tx).filter((s) => s.endpoint !== sub.endpoint);
    const next = [...others, { ...sub, createdAt: ctx.now.toISOString() }];
    setState(tx, SUBS_KEY, next);
    writeEvent(tx, {
      type: 'push.subscribed',
      entityType: 'push',
      // The endpoint is a capability URL; only its host goes in the event.
      payload: { service: host(sub.endpoint), devices: next.length },
      tz: ctx.tz,
      at: ctx.now,
    });
    return { devices: next.length };
  });
}

export function unsubscribe(db: Db, raw: unknown, ctx: ActionContext): { devices: number } {
  const { endpoint } = parseBody(pushUnsubscribeSchema, raw);
  return db.transaction((tx) => {
    const before = subscriptions(tx);
    const next = before.filter((s) => s.endpoint !== endpoint);
    if (next.length !== before.length) {
      setState(tx, SUBS_KEY, next);
      writeEvent(tx, {
        type: 'push.unsubscribed',
        entityType: 'push',
        payload: { service: host(endpoint), devices: next.length },
        tz: ctx.tz,
        at: ctx.now,
      });
    }
    return { devices: next.length };
  });
}

export interface PushDeps {
  config: Pick<Config, 'ORIGIN'>;
  sender: PushSender;
}

/**
 * Sends a message to every subscribed browser, drops subscriptions the push
 * service says are gone, and records a `notification.sent` event.
 */
export async function sendToAll(
  db: Db,
  deps: PushDeps,
  msg: PushMessage,
  ctx: ActionContext,
  reason: string,
): Promise<{ sent: number; failed: number }> {
  const subs = subscriptions(db);
  if (subs.length === 0) return { sent: 0, failed: 0 };
  const vapid = vapidKeys(db, deps.config);
  const results = await Promise.all(subs.map((s) => deps.sender.send(s, msg, vapid)));
  const gone = new Set(subs.filter((_, i) => results[i] === 'gone').map((s) => s.endpoint));
  const sent = results.filter((r) => r === 'sent').length;
  const failed = results.filter((r) => r === 'failed').length;
  db.transaction((tx) => {
    if (gone.size > 0) {
      // Re-read: a subscribe may have happened while the sends were in flight.
      setState(
        tx,
        SUBS_KEY,
        subscriptions(tx).filter((s) => !gone.has(s.endpoint)),
      );
    }
    writeEvent(tx, {
      type: 'notification.sent',
      entityType: 'push',
      payload: { reason, title: msg.title, sent, failed, removed: gone.size },
      tz: ctx.tz,
      at: ctx.now,
    });
  });
  return { sent, failed };
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Planned slots with no current log, per session, for one kind today. */
function openSessions(t: TodayBlock, which?: 'am' | 'pm') {
  if (!t.block || t.paused || !t.plan) return [];
  const logged = new Set(t.logs.map((l) => `${l.sessionKey}\u0000${l.slotKey ?? ''}`));
  return t.plan.sessions
    .filter((s) => !which || sessionMatches(which, s))
    .map((s) => ({
      name: s.name,
      open: s.slots.filter((slot) => !logged.has(`${s.key}\u0000${slot.key}`)).length,
    }))
    .filter((s) => s.open > 0);
}

/** The message for a kind's reminder, or null when there is nothing left to log. */
export function reminderMessage(
  name: Exclude<ReminderName, 'block_end'>,
  kinds: TodayBlock[],
): PushMessage | null {
  const t = kinds.find((k) => k.kind === REMINDER_KIND[name]);
  if (!t) return null;
  const which = name === 'skincare_am' ? 'am' : name === 'skincare_pm' ? 'pm' : undefined;
  const open = openSessions(t, which);
  if (open.length === 0) return null;
  const total = open.reduce((n, s) => n + s.open, 0);
  const names = open.map((s) => s.name).join(', ');
  const base = { url: '/', tag: name };
  switch (name) {
    case 'skincare_am':
    case 'skincare_pm':
      return {
        ...base,
        title: `${which === 'am' ? 'Morning' : 'Evening'} skincare`,
        body: `${plural(total, 'step')} to log (${names}).`,
      };
    case 'workout':
      return { ...base, title: 'Workout', body: `${names}: ${plural(total, 'exercise')} to log.` };
    case 'meals':
      return { ...base, title: 'Meals', body: `${plural(open.length, 'meal')} to log (${names}).` };
  }
}

const METRIC_LOOKBACK_MS = 2 * 24 * 60 * 60 * 1000;

/** Metrics whose own reminder is due now and that have no entry today. */
function dueMetrics(
  db: Conn,
  now: ReturnType<typeof wallClock>,
  today: string,
  sent: Record<string, string>,
  ctx: ActionContext,
) {
  const defs = db
    .select()
    .from(metricDefinitions)
    .where(isNull(metricDefinitions.archivedAt))
    .all();
  const since = new Date(ctx.now.getTime() - METRIC_LOOKBACK_MS).toISOString();
  const recent = currentEntries(
    db.select().from(metricEntries).where(gte(metricEntries.loggedAt, since)).all(),
  );
  const dayEnd = getSetting(db, 'day_end_hour');
  return defs.filter((d) => {
    const r = metricReminderSchema.safeParse(d.reminder);
    if (!r.success || !isMetricDue(r.data, now, sent[`metric:${d.id}`])) return false;
    return !recent.some(
      (e) => e.metricId === d.id && localDate(new Date(e.loggedAt), e.tz, dayEnd) === today,
    );
  });
}

/**
 * Sends whichever reminders are due (SPEC §6 notification times, §5.2 block-end
 * reminder). Each fires at most once per date, and only when there is something to
 * log. Does nothing while no browser is subscribed.
 */
export async function runReminders(
  db: Db,
  deps: PushDeps,
  ctx: ActionContext,
): Promise<{ name: string; title: string }[]> {
  if (subscriptions(db).length === 0) return [];
  const prefs = getSetting(db, 'notifications');
  const now = wallClock(ctx.now, ctx.tz);
  const sent = getState<Record<string, string>>(db, SENT_KEY, {});
  const outbox: { name: string; msg: PushMessage }[] = [];
  const mark = (name: string) => (sent[name] = now.date);

  const kindReminders = (['skincare_am', 'skincare_pm', 'workout', 'meals'] as const).filter(
    (n) => prefs[n] !== null && isDue(prefs[n]!, now, sent[n]),
  );
  const blockEndDue = prefs.block_end !== null && isDue(prefs.block_end, now, sent.block_end);
  const view = kindReminders.length > 0 || blockEndDue ? todayView(db, undefined, ctx) : null;

  for (const name of kindReminders) {
    mark(name);
    const msg = reminderMessage(name, view!.kinds);
    if (msg) outbox.push({ name, msg });
  }

  if (blockEndDue) {
    mark('block_end');
    const told = getState<Record<string, string>>(db, BLOCK_END_KEY, {});
    for (const b of view!.endingSoon) {
      // Once per block and end date; a new end date (pause, edit) is told again.
      if (told[b.blockId] === b.endDate) continue;
      told[b.blockId] = b.endDate;
      outbox.push({
        name: 'block_end',
        msg: {
          title: 'Block ending',
          body:
            b.daysLeft === 0
              ? `${b.name} ends today.`
              : `${b.name} ends in ${plural(b.daysLeft, 'day')} (${b.endDate}).`,
          url: `/blocks/${b.blockId}`,
          tag: `block_end_${b.blockId.slice(-8)}`,
        },
      });
    }
    setState(db, BLOCK_END_KEY, told);
  }

  if (prefs.metrics) {
    const today = view?.today ?? localDate(ctx.now, ctx.tz, getSetting(db, 'day_end_hour'));
    for (const d of dueMetrics(db, now, today, sent, ctx)) {
      mark(`metric:${d.id}`);
      outbox.push({
        name: `metric:${d.id}`,
        msg: {
          title: d.name,
          body: `Time to log ${d.name.toLowerCase()}.`,
          url: '/more/metrics',
          tag: `metric_${d.id.slice(-8)}`,
        },
      });
    }
  }

  setState(db, SENT_KEY, sent);
  for (const o of outbox) await sendToAll(db, deps, o.msg, ctx, o.name);
  return outbox.map((o) => ({ name: o.name, title: o.msg.title }));
}
