import {
  LIBRARY_KINDS,
  libraryCreateBodySchema,
  libraryListQuerySchema,
  libraryMergeBodySchema,
  libraryUpdateBodySchema,
  type LibraryItem,
  type LibraryListResponse,
  type LibraryTagCount,
} from '@replan/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { ApiError, parseBody } from '../errors.js';
import { requestTz } from '../events.js';
import {
  createItem,
  getItem,
  listItems,
  mergeItems,
  setArchived,
  tagCounts,
  toApiItem,
  updateItem,
  type ActionContext,
} from './service.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
}

type IdParams = { Params: { id: string } };

/** Library CRUD, archive and merge (SPEC §6 More → Library). All routes need a session. */
export function registerLibraryRoutes(app: FastifyInstance, { config, db, now }: Deps): void {
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: now(),
  });

  app.get('/api/library', async (req): Promise<LibraryListResponse> =>
    listItems(db, parseBody(libraryListQuerySchema, req.query)),
  );

  app.get('/api/library/tags', async (req): Promise<LibraryTagCount[]> => {
    const { kind } = parseBody(z.object({ kind: z.enum(LIBRARY_KINDS).optional() }), req.query);
    return tagCounts(db, kind);
  });

  app.get<IdParams>('/api/library/:id', async (req): Promise<LibraryItem> => {
    const row = getItem(db, req.params.id);
    if (!row) throw new ApiError(404, 'not_found');
    return toApiItem(row);
  });

  app.post('/api/library', async (req, reply): Promise<LibraryItem> => {
    const body = parseBody(libraryCreateBodySchema, req.body);
    const { item, created } = createItem(db, body, ctx(req));
    reply.code(created ? 201 : 200);
    return toApiItem(item);
  });

  app.patch<IdParams>('/api/library/:id', async (req): Promise<LibraryItem> =>
    toApiItem(
      updateItem(db, req.params.id, parseBody(libraryUpdateBodySchema, req.body), ctx(req)),
    ),
  );

  app.post<IdParams>('/api/library/:id/archive', async (req): Promise<LibraryItem> =>
    toApiItem(setArchived(db, req.params.id, true, ctx(req))),
  );

  app.post<IdParams>('/api/library/:id/unarchive', async (req): Promise<LibraryItem> =>
    toApiItem(setArchived(db, req.params.id, false, ctx(req))),
  );

  app.post('/api/library/merge', async (req): Promise<LibraryItem> => {
    const { sourceId, targetId } = parseBody(libraryMergeBodySchema, req.body);
    return toApiItem(mergeItems(db, sourceId, targetId, ctx(req)));
  });
}
