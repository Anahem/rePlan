import { z } from 'zod';

/** Response of `GET /api/health` (SPEC §10: polled by the uptime cron and the PWA). */
export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  db: z.literal('ok'),
  version: z.string().min(1),
  time: z.iso.datetime(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
