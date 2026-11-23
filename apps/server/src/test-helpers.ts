import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newId } from '@replan/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from './app.js';
import type { PushSender } from './push/service.js';
import type { ReplanAi } from './replan/ai.js';
import { SESSION_COOKIE } from './auth/index.js';
import { randomToken, sha256 } from './auth/tokens.js';
import { loadConfig } from './config.js';
import { openDb, type Db } from './db/index.js';
import { sessions } from './db/schema.js';

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  /** Temporary folder for photo files. */
  photoDir: string;
  /** Moves the clock used by the app. */
  setNow: (d: Date) => void;
  call: (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: unknown,
  ) => Promise<LightMyRequestResponse>;
  /** A request with a raw body, such as a photo upload. */
  send: (
    method: 'PUT' | 'POST',
    url: string,
    body: Buffer,
    contentType: string,
  ) => Promise<LightMyRequestResponse>;
  close: () => Promise<void>;
}

/** An app on an in-memory database with a signed-in session (auth is tested separately). */
export async function signedInApp(
  start = new Date('2026-11-23T10:00:00Z'),
  opts: { replanAi?: ReplanAi | null; env?: Record<string, string>; pushSender?: PushSender } = {},
): Promise<TestApp> {
  let now = start;
  const db = openDb(':memory:');
  const photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'replan-test-photos-'));
  const app = await buildApp({
    photoDir,
    exportDir: path.join(photoDir, '.exports'),
    config: loadConfig({ LOG_LEVEL: 'silent', SETUP_TOKEN: 'x', ...opts.env }),
    db,
    now: () => now,
    replanAi: opts.replanAi ?? null,
    pushSender: opts.pushSender,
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
    photoDir,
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
    send: (method, url, body, contentType) =>
      app.inject({
        method,
        url,
        payload: body,
        headers: { cookie, 'x-timezone': 'Europe/London', 'content-type': contentType },
      }),
    close: async () => {
      await app.close();
      db.$client.close();
      fs.rmSync(photoDir, { recursive: true, force: true });
    },
  };
}
