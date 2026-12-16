import { desc } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { events } from './db/schema.js';
import { runDailyJobs } from './timerules/service.js';

/** The device's last known time zone: "today" follows the phone (SPEC §5.1). */
export function lastKnownTz(db: Db, fallback: string): string {
  return (
    db.select({ tz: events.tz }).from(events).orderBy(desc(events.at)).limit(1).get()?.tz ??
    fallback
  );
}

const EVERY_MS = 15 * 60 * 1000;

/**
 * The nightly job (SPEC §5.3–5.4), run at start and every 15 minutes so a day is
 * closed soon after it ends in the phone's time zone. Each run is idempotent.
 */
export function startJobs(db: Db, config: Config, log: FastifyBaseLogger): () => void {
  const run = () => {
    try {
      runDailyJobs(db, { tz: lastKnownTz(db, config.DEFAULT_TZ), now: new Date() });
    } catch (err) {
      log.error({ err }, 'daily jobs failed');
    }
  };
  run();
  const timer = setInterval(run, EVERY_MS);
  timer.unref();

  return () => {
    clearInterval(timer);
  };
}
