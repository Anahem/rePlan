import fs from 'node:fs';
import { PHOTO_MAX_BYTES } from '@replan/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { ApiError } from '../errors.js';
import { requestTz } from '../events.js';
import type { ActionContext } from '../library/service.js';
import {
  createEntry,
  createMetric,
  deleteEntry,
  editMetric,
  getMetric,
  listEntries,
  listMetrics,
  setMetricArchived,
} from '../metrics/service.js';
import { timeline } from '../timeline/service.js';
import {
  addPhotos,
  archivePhoto,
  createPost,
  editPost,
  getPost,
  photoFile,
  uploadPhoto,
} from './service.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
  photoDir: string;
}

type IdParams = { Params: { id: string } };

/** Journal, photos, timeline and metrics (SPEC §6, §8). All routes need a session. */
export function registerJournalRoutes(
  app: FastifyInstance,
  { config, db, now, photoDir }: Deps,
): void {
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: now(),
  });

  // Photo bytes arrive as the raw request body.
  app.addContentTypeParser(
    /^(image\/[\w.+-]+|application\/octet-stream)$/,
    { parseAs: 'buffer', bodyLimit: PHOTO_MAX_BYTES },
    (_req, body, done) => done(null, body),
  );

  // ---- journal ------------------------------------------------------------

  app.post('/api/posts', async (req, reply) => {
    const { post, created } = createPost(db, req.body, ctx(req));
    reply.code(created ? 201 : 200);
    return post;
  });
  app.get<IdParams>('/api/posts/:id', async (req) => getPost(db, req.params.id));
  app.patch<IdParams>('/api/posts/:id', async (req) =>
    editPost(db, req.params.id, req.body, ctx(req)),
  );
  app.post<IdParams>('/api/posts/:id/photos', async (req) =>
    addPhotos(db, req.params.id, req.body, ctx(req)),
  );

  // ---- photos -------------------------------------------------------------

  app.put<IdParams>('/api/photos/:id', async (req) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new ApiError(415, 'expected_image');
    }
    return uploadPhoto(db, photoDir, req.params.id, req.body, ctx(req));
  });
  app.post<IdParams>('/api/photos/:id/archive', async (req) =>
    archivePhoto(db, req.params.id, ctx(req)),
  );

  const sendPhoto = (thumb: boolean) =>
    async function (req: FastifyRequest<IdParams>, reply: FastifyReply) {
      const file = photoFile(db, photoDir, req.params.id, thumb);
      if (!fs.existsSync(file)) throw new ApiError(404, 'not_found');
      // Only for this session: the browser may cache it, shared caches may not (SPEC §8 step 6).
      reply.type('image/jpeg').header('Cache-Control', 'private, max-age=31536000, immutable');
      return reply.send(fs.createReadStream(file));
    };
  app.get<IdParams>('/api/photos/:id', sendPhoto(false));
  app.get<IdParams>('/api/photos/:id/thumb', sendPhoto(true));

  // ---- timeline -----------------------------------------------------------

  app.get('/api/timeline', async (req) => timeline(db, req.query, ctx(req)));

  // ---- metrics ------------------------------------------------------------

  app.get('/api/metrics', async () => listMetrics(db));
  app.post('/api/metrics', async (req, reply) => {
    reply.code(201);
    return createMetric(db, req.body, ctx(req));
  });
  app.get<IdParams>('/api/metrics/:id', async (req) => getMetric(db, req.params.id));
  app.patch<IdParams>('/api/metrics/:id', async (req) =>
    editMetric(db, req.params.id, req.body, ctx(req)),
  );
  app.post<IdParams>('/api/metrics/:id/archive', async (req) =>
    setMetricArchived(db, req.params.id, true, ctx(req)),
  );
  app.post<IdParams>('/api/metrics/:id/restore', async (req) =>
    setMetricArchived(db, req.params.id, false, ctx(req)),
  );
  app.get<IdParams>('/api/metrics/:id/entries', async (req) => listEntries(db, req.params.id));
  app.post('/api/metric-entries', async (req, reply) => {
    const { entry, created } = createEntry(db, req.body, ctx(req));
    reply.code(created ? 201 : 200);
    return entry;
  });
  app.post<IdParams>('/api/metric-entries/:id/delete', async (req) =>
    deleteEntry(db, req.params.id, req.body, ctx(req)),
  );
}
