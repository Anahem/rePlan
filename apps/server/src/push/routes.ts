import { APP_NAME, type SettingsResponse } from '@replan/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { requestTz } from '../events.js';
import type { ActionContext } from '../library/service.js';
import { spentThisMonth } from '../replan/service.js';
import { allSettings, updateSettings } from '../settings.js';
import {
  sendToAll,
  subscribe,
  subscriptions,
  unsubscribe,
  vapidKeys,
  type PushSender,
} from './service.js';

interface Deps {
  config: Config;
  db: Db;
  now: () => Date;
  sender: PushSender;
  aiAvailable: boolean;
}

/** Settings (SPEC §6) and Web Push subscriptions. All routes need a session. */
export function registerSettingsRoutes(app: FastifyInstance, deps: Deps): void {
  const { config, db } = deps;
  const ctx = (req: FastifyRequest): ActionContext => ({
    tz: requestTz(req, config.DEFAULT_TZ),
    now: deps.now(),
  });

  const view = (c: ActionContext, settings = allSettings(db)): SettingsResponse => ({
    settings,
    ai: {
      capGbp: config.AI_MONTHLY_CAP_GBP,
      spentGbp: Math.round(spentThisMonth(db, c) * 100) / 100,
      available: deps.aiAvailable,
    },
    push: { publicKey: vapidKeys(db, config).publicKey, devices: subscriptions(db).length },
  });

  app.get('/api/settings', async (req) => view(ctx(req)));
  app.patch('/api/settings', async (req) => {
    const c = ctx(req);
    return view(c, updateSettings(db, req.body, c));
  });

  app.post('/api/push/subscriptions', async (req, reply) => {
    reply.code(201);
    return subscribe(db, req.body, ctx(req));
  });
  app.delete('/api/push/subscriptions', async (req) => unsubscribe(db, req.body, ctx(req)));
  app.post('/api/push/test', async (req) =>
    sendToAll(
      db,
      deps,
      { title: APP_NAME, body: 'Notifications are on.', url: '/more/settings', tag: 'test' },
      ctx(req),
      'test',
    ),
  );
}
