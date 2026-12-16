import type { SettingsResponse } from '@replan/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { requestTz } from './events.js';
import type { ActionContext } from './library/service.js';
import { allSettings, updateSettings } from './settings.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
}

/** Settings (SPEC §6). All routes need a session. */
export function registerSettingsRoutes(app: FastifyInstance, deps: Deps): void {
  const { config, db } = deps;
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: deps.now(),
  });

  app.get('/api/settings', async (): Promise<SettingsResponse> => ({ settings: allSettings(db) }));
  app.patch('/api/settings', async (req): Promise<SettingsResponse> => ({
    settings: updateSettings(db, req.body, ctx(req)),
  }));
}
