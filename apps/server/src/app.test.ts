import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { healthResponseSchema } from '@replan/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb, type Db } from './db/index.js';

describe('server app', () => {
  let app: FastifyInstance;
  let db: Db;
  let webDist: string;

  beforeAll(async () => {
    webDist = fs.mkdtempSync(path.join(os.tmpdir(), 'replan-web-'));
    fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><title>shell</title>');
    fs.writeFileSync(path.join(webDist, 'sw.js'), '// sw');
    db = openDb(':memory:');
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'silent', WEB_DIST: webDist }),
      db,
    });
  });

  afterAll(async () => {
    await app.close();
    db.$client.close();
    fs.rmSync(webDist, { recursive: true, force: true });
  });

  it('GET /api/health reports ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(healthResponseSchema.parse(res.json()).status).toBe('ok');
  });

  it('sends a strict Content-Security-Policy', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
  });

  it('serves the SPA shell for client routes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/timeline',
      headers: { accept: 'text/html' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<title>shell</title>');
  });

  it('never revalidates the service worker from cache', async () => {
    const res = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/nope',
      headers: { accept: 'text/html' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });
});
