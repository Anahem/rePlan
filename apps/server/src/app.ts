import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import { healthResponseSchema, type HealthResponse } from '@replan/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { DEFAULT_RATE_LIMITS, registerAuth, type RateLimits } from './auth/index.js';
import type { WebAuthnLib } from './auth/webauthn.js';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { ApiError } from './errors.js';
import { registerAnalysisRoutes } from './analysis/routes.js';
import { registerBlockRoutes } from './blocks/routes.js';
import { exportDirFor } from './export/service.js';
import { registerLogRoutes } from './logs/routes.js';
import { registerJournalRoutes } from './journal/routes.js';
import { photoDirFor } from './journal/service.js';
import { registerLibraryRoutes } from './library/routes.js';
import { anthropicAi, devMockAi, type ReplanAi } from './replan/ai.js';
import { registerReplanRoutes } from './replan/routes.js';
import { registerSettingsRoutes } from './push/routes.js';
import { webPushSender, type PushSender } from './push/service.js';
import { VERSION } from './version.js';

export interface AppDeps {
  config: Config;
  db: Db;
  /** Tests replace the WebAuthn verifiers and the clock, and loosen rate limits. */
  webauthn?: WebAuthnLib;
  rateLimits?: RateLimits;
  now?: () => Date;
  /** Where photo files go; default `DATA_DIR/photos`. */
  photoDir?: string;
  /** Where finished exports wait for download; default `DATA_DIR/exports`. */
  exportDir?: string;
  /** The Replan AI; default Anthropic when `ANTHROPIC_API_KEY` is set. Null disables it. */
  replanAi?: ReplanAi | null;
  /** Web Push delivery; tests pass a fake. */
  pushSender?: PushSender;
}

/** apps/web/dist, resolved from src/ or dist/. */
const DEFAULT_WEB_DIST = fileURLToPath(new URL('../../web/dist', import.meta.url));

/** Files the browser must always revalidate so a new deploy is picked up. */
const NO_CACHE = new Set([
  'index.html',
  'sw.js',
  'push-sw.js',
  'registerSW.js',
  'manifest.webmanifest',
]);

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, db } = deps;
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
    trustProxy: '127.0.0.1',
  });

  // Strict CSP: only our own origin, no third-party scripts, fonts or analytics (SPEC §10).
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply
        .code(err.statusCode)
        .send(err.issues ? { error: err.code, issues: err.issues } : { error: err.code });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    return reply.send(err);
  });

  // Sessions, passkeys and the guard that protects every other /api route (SPEC §10).
  await registerAuth(app, {
    config,
    db,
    webauthn: deps.webauthn,
    rateLimits: deps.rateLimits ?? DEFAULT_RATE_LIMITS,
    now: deps.now,
  });

  const now = deps.now ?? (() => new Date());
  registerLibraryRoutes(app, { config, db, now });
  registerBlockRoutes(app, { config, db, now });
  registerLogRoutes(app, { config, db, now });
  const photoDir = deps.photoDir ?? photoDirFor(config);
  registerJournalRoutes(app, { config, db, now, photoDir });
  registerAnalysisRoutes(app, {
    config,
    db,
    now,
    photoDir,
    exportDir: deps.exportDir ?? exportDirFor(config),
  });
  const ai =
    deps.replanAi !== undefined
      ? deps.replanAi
      : config.AI_MOCK === '1'
        ? devMockAi()
        : anthropicAi(config);
  registerReplanRoutes(app, { config, db, now, photoDir, ai });
  registerSettingsRoutes(app, {
    config,
    db,
    now,
    sender: deps.pushSender ?? webPushSender,
    aiAvailable: ai !== null,
  });

  app.get('/api/health', { config: { auth: 'public' } }, async (): Promise<HealthResponse> => {
    db.$client.prepare('SELECT 1').get();
    return healthResponseSchema.parse({
      status: 'ok',
      db: 'ok',
      version: VERSION,
      time: new Date().toISOString(),
    });
  });

  const webDist = path.resolve(config.WEB_DIST ?? DEFAULT_WEB_DIST);
  const hasWeb = fs.existsSync(path.join(webDist, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      setHeaders(res, filePath) {
        const name = path.basename(filePath);
        if (NO_CACHE.has(name)) {
          res.header('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
  } else {
    app.log.warn({ webDist }, 'PWA build not found; serving the API only');
  }

  app.setNotFoundHandler((req, reply) => {
    const isApi = req.url === '/api' || req.url.startsWith('/api/');
    // Client-side routes (/timeline, /blocks, ...) get the SPA shell.
    if (!isApi && hasWeb && req.method === 'GET' && req.headers.accept?.includes('text/html')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  return app;
}
