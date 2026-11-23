import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from '../db/index.js';
import { requestTz } from '../events.js';
import type { ActionContext } from '../library/service.js';
import {
  decideProposal,
  getReplan,
  pendingView,
  retryReplan,
  runReplan,
  startReplan,
  type ReplanDeps,
} from './service.js';

type IdParams = { Params: { id: string } };

/** Replan (SPEC §7). All routes need a session. */
export function registerReplanRoutes(app: FastifyInstance, deps: ReplanDeps & { db: Db }): void {
  const { db, config } = deps;
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: deps.now(),
  });
  /** Runs started by this process, so shutdown can wait for them. */
  const running = new Set<Promise<void>>();
  const run = (id: string, tz: string) => {
    const p = runReplan(db, deps, id, tz).finally(() => running.delete(p));
    running.add(p);
  };
  app.addHook('onClose', async () => {
    await Promise.allSettled([...running]);
  });

  app.get('/api/replan/pending', async (req) => pendingView(db, deps, ctx(req)));

  app.post('/api/replan', async (req, reply) => {
    const c = ctx(req);
    const { id } = startReplan(db, deps, c);
    // Answer first: the 202 is the confirmation of receipt (SPEC §7 step 3).
    setImmediate(() => run(id, c.tz));
    return reply.code(202).send({ id });
  });

  app.get<IdParams>('/api/replan/:id', async (req) => getReplan(db, req.params.id));

  app.post<IdParams>('/api/replan/:id/retry', async (req, reply) => {
    const c = ctx(req);
    const { id } = retryReplan(db, deps, req.params.id, c);
    setImmediate(() => run(id, c.tz));
    return reply.code(202).send({ id });
  });

  app.post<IdParams>('/api/replan/proposals/:id/decision', async (req) =>
    decideProposal(db, req.params.id, req.body, ctx(req)),
  );
}
