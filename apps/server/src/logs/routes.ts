import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { parseBody } from '../errors.js';
import { requestTz } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { swapPromptAnswerSchema } from '@replan/shared';
import { answerPrompt, pauseAll, pauseBlock, resumeBlock } from '../timerules/service.js';
import { createLog, deleteLog, swapOptions, todayView } from './service.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
}

const todayQuery = z.object({ date: z.iso.date().optional() });
const swapQuery = z.object({
  block_id: z.string().min(1),
  date: z.iso.date(),
  session_key: z.string().min(1),
  slot_key: z.string().min(1),
  show_all: z
    .enum(['0', '1', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});

/** Today, logging and swaps (SPEC §5.3–5.8, §6). All routes need a session. */
export function registerLogRoutes(app: FastifyInstance, { config, db, now }: Deps): void {
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: now(),
  });

  app.get('/api/today', async (req) =>
    todayView(db, parseBody(todayQuery, req.query).date, ctx(req)),
  );

  app.post('/api/logs', async (req, reply) => {
    const { log, created, promptId } = createLog(db, req.body as never, ctx(req));
    reply.code(created ? 201 : 200);
    return { ...log, promptId: promptId ?? null };
  });

  app.post<{ Params: { id: string } }>('/api/logs/:id/delete', async (req) =>
    deleteLog(db, req.params.id, req.body as never, ctx(req)),
  );

  app.get('/api/swaps', async (req) => swapOptions(db, parseBody(swapQuery, req.query), ctx(req)));

  // ---- pauses and prompts (SPEC §5.9, §5.10) ------------------------------

  app.post<{ Params: { id: string } }>('/api/blocks/:id/pause', async (req) =>
    pauseBlock(db, req.params.id, req.body as never, ctx(req)),
  );
  app.post<{ Params: { id: string } }>('/api/blocks/:id/resume', async (req) =>
    resumeBlock(db, req.params.id, req.body, ctx(req)),
  );
  app.post('/api/pauses', async (req) => pauseAll(db, req.body, ctx(req)));

  app.post<{ Params: { id: string } }>('/api/swap-prompts/:id/answer', async (req) =>
    answerPrompt(db, req.params.id, parseBody(swapPromptAnswerSchema, req.body).response, ctx(req)),
  );
}
