import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq } from 'drizzle-orm';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { events } from '../db/schema.js';
import { requestTz } from '../events.js';
import { createExport, takeExport } from '../export/service.js';
import type { ActionContext } from '../library/service.js';
import { analysis, compareBlocks, exerciseHistoryView } from './service.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
  photoDir: string;
  exportDir: string;
}

type IdParams = { Params: { id: string } };

/** Analysis (SPEC §9) and the ZIP export. All routes need a session. */
export function registerAnalysisRoutes(app: FastifyInstance, deps: Deps): void {
  const { config, db } = deps;
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: deps.now(),
  });

  app.get('/api/analysis', async (req) => analysis(db, req.query, ctx(req)));
  app.get('/api/analysis/compare', async (req) => compareBlocks(db, req.query, ctx(req)));
  app.get<IdParams>('/api/analysis/exercises/:id', async (req) =>
    exerciseHistoryView(db, req.params.id),
  );

  app.post('/api/exports', async (req, reply) => {
    reply.code(201);
    return createExport(db, deps, req.body, ctx(req));
  });
  app.get<IdParams>('/api/exports/:id', async (req, reply) => {
    const buf = takeExport(deps.exportDir, req.params.id);
    const ev = db
      .select()
      .from(events)
      .where(and(eq(events.type, 'export.created'), eq(events.entityId, req.params.id)))
      .get();
    const name = (ev?.payload as { filename?: string } | null)?.filename ?? 'replan-export.zip';
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Cache-Control', 'no-store')
      .send(buf);
  });
}
