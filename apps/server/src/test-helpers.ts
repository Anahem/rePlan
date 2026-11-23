import { newId } from '@replan/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from './app.js';
import { SESSION_COOKIE } from './auth/index.js';
import { randomToken, sha256 } from './auth/tokens.js';
import { loadConfig } from './config.js';
import { openDb, type Db } from './db/index.js';
import { sessions } from './db/schema.js';

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  /** Moves the clock used by the app. */
  setNow: (d: Date) => void;
  call: (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
  ) => Promise<LightMyRequestResponse>;
  close: () => Promise<void>;
}

/** An app on an in-memory database with a signed-in session (auth is tested separately). */
export async function signedInApp(start = new Date('2026-11-23T10:00:00Z')): Promise<TestApp> {
  let now = start;
  const db = openDb(':memory:');
  const app = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'silent', SETUP_TOKEN: 'x' }),
    db,
    now: () => now,
  });
  const token = randomToken();
  db.insert(sessions)
    .values({
      id: newId(),
      tokenHash: sha256(token),
      method: 'passkey',
      createdAt: now.toISOString(),
      lastSeenAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 365 * 86_400_000).toISOString(),
    })
    .run();
  const cookie = `${SESSION_COOKIE}=${app.signCookie(token)}`;
  return {
    app,
    db,
    setNow: (d) => {
      now = d;
    },
    call: (method, url, body) =>
      app.inject({
        method,
        url,
        payload: body as object | undefined,
        headers: { cookie, 'x-timezone': 'Europe/London' },
      }),
    close: async () => {
      await app.close();
      db.$client.close();
    },
  };
}
