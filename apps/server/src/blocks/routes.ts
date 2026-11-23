import {
  activateBodySchema,
  blockSaveBodySchema,
  importConfirmBodySchema,
  rerunBodySchema,
  type BlockDetail,
  type BlockSummary,
} from '@replan/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { parseBody } from '../errors.js';
import { requestTz } from '../events.js';
import {
  confirmBlockImport,
  confirmLibraryCsv,
  getImport,
  previewBlockImport,
  previewLibraryCsv,
  rejectImport,
} from '../imports/service.js';
import type { ActionContext } from '../library/service.js';
import {
  activateBlock,
  archiveBlock,
  blockDetail,
  createDraft,
  exportBlock,
  listBlocks,
  queueBlock,
  rerunBlock,
  reviseBlock,
  unqueueBlock,
} from './service.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
}

type IdParams = { Params: { id: string } };
const versionQuery = z.object({ version: z.coerce.number().int().min(1).optional() });
const rawBody = z.strictObject({ raw: z.string().min(1) });

/** Blocks (SPEC §5.2, §6) and imports (SPEC §4). All routes need a session. */
export function registerBlockRoutes(app: FastifyInstance, { config, db, now }: Deps): void {
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: now(),
  });
  const detail = (req: FastifyRequest, id: string, version?: number) =>
    blockDetail(db, id, version, ctx(req));

  app.get('/api/blocks', async (req): Promise<BlockSummary[]> => listBlocks(db, ctx(req)));

  app.post('/api/blocks', async (req, reply): Promise<BlockDetail> => {
    const body = parseBody(blockSaveBodySchema, req.body);
    const block = createDraft(
      db,
      { id: body.id, definition: body.definition, reason: 'build' },
      ctx(req),
    );
    reply.code(201);
    return detail(req, block.id);
  });

  app.get<IdParams>('/api/blocks/:id', async (req): Promise<BlockDetail> => {
    const { version } = parseBody(versionQuery, req.query);
    return detail(req, req.params.id, version);
  });

  app.put<IdParams>('/api/blocks/:id/definition', async (req): Promise<BlockDetail> => {
    const body = parseBody(blockSaveBodySchema, req.body);
    reviseBlock(db, req.params.id, body.definition, ctx(req));
    return detail(req, req.params.id);
  });

  app.post<IdParams>('/api/blocks/:id/activate', async (req): Promise<BlockDetail> => {
    const { start_date } = parseBody(activateBodySchema, req.body);
    activateBlock(db, req.params.id, start_date, ctx(req));
    return detail(req, req.params.id);
  });

  app.post<IdParams>('/api/blocks/:id/queue', async (req): Promise<BlockDetail> => {
    queueBlock(db, req.params.id, ctx(req));
    return detail(req, req.params.id);
  });

  app.delete<IdParams>('/api/blocks/:id/queue', async (req): Promise<BlockDetail> => {
    unqueueBlock(db, req.params.id, ctx(req));
    return detail(req, req.params.id);
  });

  app.post<IdParams>('/api/blocks/:id/archive', async (req): Promise<BlockDetail> => {
    archiveBlock(db, req.params.id, ctx(req));
    return detail(req, req.params.id);
  });

  app.post<IdParams>('/api/blocks/:id/rerun', async (req, reply): Promise<BlockDetail> => {
    const { from } = parseBody(rerunBodySchema, req.body);
    const block = rerunBlock(db, req.params.id, from, ctx(req));
    reply.code(201);
    return detail(req, block.id);
  });

  app.get<IdParams>('/api/blocks/:id/export', async (req, reply) => {
    const { version } = parseBody(versionQuery, req.query);
    const { definition, filename } = exportBlock(db, req.params.id, version);
    reply
      .header('content-type', 'application/json; charset=utf-8')
      .header('content-disposition', `attachment; filename="${filename}"`);
    return `${JSON.stringify(definition, null, 2)}\n`;
  });

  // ---- imports -------------------------------------------------------------

  app.post('/api/imports/blocks', { bodyLimit: 512 * 1024 }, async (req) =>
    previewBlockImport(db, parseBody(rawBody, req.body).raw, ctx(req)),
  );

  app.post('/api/imports/library', { bodyLimit: 512 * 1024 }, async (req) =>
    previewLibraryCsv(db, parseBody(rawBody, req.body).raw, ctx(req)),
  );

  app.get<IdParams>('/api/imports/:id', async (req) => getImport(db, req.params.id));

  app.post<IdParams>('/api/imports/:id/confirm', async (req) => {
    const preview = getImport(db, req.params.id);
    if ('rows' in preview) return confirmLibraryCsv(db, req.params.id, ctx(req));
    const { fixes } = parseBody(importConfirmBodySchema, req.body);
    return confirmBlockImport(db, req.params.id, fixes, ctx(req));
  });

  app.post<IdParams>('/api/imports/:id/reject', async (req) => {
    rejectImport(db, req.params.id, ctx(req));
    return { ok: true };
  });
}
