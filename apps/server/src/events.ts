import { TZ_HEADER, isValidTimeZone, newId } from '@replan/shared';
import type { FastifyRequest } from 'fastify';
import type { Db } from './db/index.js';
import { events } from './db/schema.js';

export interface EventInput {
  type: string;
  entityType: string;
  entityId?: string | null;
  payload?: Record<string, unknown>;
  tz: string;
  at?: Date;
}

/** Appends one row to `events` (SPEC §3). Events are never updated or deleted. */
export function writeEvent(db: Pick<Db, 'insert'>, e: EventInput): void {
  db.insert(events)
    .values({
      id: newId(),
      at: (e.at ?? new Date()).toISOString(),
      tz: e.tz,
      type: e.type,
      entityType: e.entityType,
      entityId: e.entityId ?? null,
      payload: e.payload ?? {},
    })
    .run();
}

/** The device time zone sent by the PWA (`X-Timezone`), or `fallback` if missing or invalid. */
export function requestTz(req: FastifyRequest, fallback: string): string {
  const tz = req.headers[TZ_HEADER];
  return typeof tz === 'string' && isValidTimeZone(tz) ? tz : fallback;
}
