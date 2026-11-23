import {
  RECOVERY_CODE_COUNT,
  authStateSchema,
  passkeySchema,
  recoveryCodesResponseSchema,
  sessionSchema,
} from '@replan/shared';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { openDb, type Db } from '../db/index.js';
import { credentials, events, sessions } from '../db/schema.js';
import { SESSION_COOKIE } from './index.js';
import { simpleWebAuthn, type WebAuthnLib } from './webauthn.js';

const ORIGIN = 'https://tracker.example.ts.net';
const SETUP_TOKEN = 'ABCD-EFGH-JKMN-PQRS';
const DAY = 24 * 60 * 60 * 1000;

/**
 * Fake verifiers: a "response" is `{ id, challenge }`. They check the challenge
 * through the server's callback exactly like the real library does, so challenge
 * handling is tested; the cryptography is covered by the end-to-end tests.
 */
const fakeWebAuthn: WebAuthnLib = {
  ...simpleWebAuthn,
  verifyRegistrationResponse: async ({ response, expectedChallenge }) => {
    const r = response as unknown as { id: string; challenge: string };
    if (typeof expectedChallenge !== 'function' || !(await expectedChallenge(r.challenge))) {
      throw new Error('Unexpected registration response challenge');
    }
    return {
      verified: true,
      registrationInfo: {
        fmt: 'none',
        aaguid: '00000000-0000-0000-0000-000000000000',
        credential: {
          id: r.id,
          publicKey: new Uint8Array([1, 2, 3]),
          counter: 0,
          transports: ['internal', 'hybrid'],
        },
        credentialType: 'public-key',
        attestationObject: new Uint8Array(),
        userVerified: true,
        credentialDeviceType: 'multiDevice',
        credentialBackedUp: true,
        origin: ORIGIN,
      },
    };
  },
  verifyAuthenticationResponse: async ({ response, expectedChallenge, credential }) => {
    const r = response as unknown as { id: string; challenge: string };
    if (typeof expectedChallenge !== 'function' || !(await expectedChallenge(r.challenge))) {
      throw new Error('Unexpected authentication response challenge');
    }
    if (credential.id !== r.id) throw new Error('wrong credential');
    return {
      verified: true,
      authenticationInfo: {
        credentialID: r.id,
        newCounter: credential.counter + 1,
        userVerified: true,
        credentialDeviceType: 'multiDevice',
        credentialBackedUp: true,
        origin: ORIGIN,
        rpID: 'tracker.example.ts.net',
      },
    };
  },
};

let app: FastifyInstance;
let db: Db;
let clock: Date;

async function start(rateLimits = { strict: 1000, normal: 1000 }) {
  db = openDb(':memory:');
  clock = new Date('2026-11-23T08:00:00Z');
  app = await buildApp({
    config: loadConfig({ LOG_LEVEL: 'silent', ORIGIN, SETUP_TOKEN }),
    db,
    webauthn: fakeWebAuthn,
    rateLimits,
    now: () => clock,
  });
}

afterEach(async () => {
  await app.close();
  db.$client.close();
});

function sessionCookie(res: LightMyRequestResponse): string | undefined {
  return res.cookies.find((c) => c.name === SESSION_COOKIE)?.value || undefined;
}

type Req = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  body?: unknown;
  cookie?: string;
  headers?: Record<string, string>;
};

function call({ method = 'GET', url, body, cookie, headers = {} }: Req) {
  return app.inject({
    method,
    url,
    payload: body as object | undefined,
    headers: {
      'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
      'x-timezone': 'Asia/Kolkata',
      ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}),
      ...headers,
    },
  });
}

/** Runs first-run setup and returns the session cookie and the recovery codes. */
async function setup(credentialId = 'cred-iphone') {
  const opts = await call({
    method: 'POST',
    url: '/api/auth/setup/options',
    body: { token: SETUP_TOKEN },
  });
  expect(opts.statusCode).toBe(200);
  const res = await call({
    method: 'POST',
    url: '/api/auth/setup/verify',
    body: { token: SETUP_TOKEN, response: { id: credentialId, challenge: opts.json().challenge } },
  });
  expect(res.statusCode).toBe(200);
  return {
    cookie: sessionCookie(res)!,
    codes: recoveryCodesResponseSchema.parse(res.json()).recoveryCodes,
    res,
  };
}

async function login(credentialId = 'cred-iphone') {
  const opts = await call({ method: 'POST', url: '/api/auth/login/options' });
  expect(opts.statusCode).toBe(200);
  return call({
    method: 'POST',
    url: '/api/auth/login/verify',
    body: { response: { id: credentialId, challenge: opts.json().challenge } },
  });
}

async function addPasskey(cookie: string, credentialId: string, name?: string) {
  const opts = await call({ method: 'POST', url: '/api/auth/passkeys/options', cookie });
  expect(opts.statusCode).toBe(200);
  return call({
    method: 'POST',
    url: '/api/auth/passkeys/verify',
    cookie,
    body: { response: { id: credentialId, challenge: opts.json().challenge }, name },
  });
}

const eventTypes = () =>
  db
    .select()
    .from(events)
    .all()
    .map((e) => e.type);

describe('first-run setup', () => {
  beforeEach(() => start());

  it('reports that setup is needed and protects other routes', async () => {
    const state = authStateSchema.parse((await call({ url: '/api/auth/state' })).json());
    expect(state).toEqual({ setupRequired: true, signedIn: false, needsPasskey: false });
    expect((await call({ url: '/api/auth/passkeys' })).statusCode).toBe(401);
    expect((await call({ url: '/api/health' })).statusCode).toBe(200);
  });

  it('refuses a wrong setup token', async () => {
    const res = await call({
      method: 'POST',
      url: '/api/auth/setup/options',
      body: { token: 'NOPE' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'bad_token' });
  });

  it('accepts the token typed loosely (case, spaces, O for 0)', async () => {
    const res = await call({
      method: 'POST',
      url: '/api/auth/setup/options',
      body: { token: 'abcd efgh jkmn pqrs' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      rp: { id: 'tracker.example.ts.net', name: 'rePlan' },
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
  });

  it('registers the first passkey, shows 10 codes once and signs in', async () => {
    const { cookie, codes, res } = await setup();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const c of codes) expect(c).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    expect(setCookie).toMatch(/Max-Age=2592000/);

    const state = (await call({ url: '/api/auth/state', cookie })).json();
    expect(state).toEqual({ setupRequired: false, signedIn: true, needsPasskey: false });

    const passkeys = (await call({ url: '/api/auth/passkeys', cookie })).json();
    expect(passkeys).toHaveLength(1);
    expect(passkeySchema.parse(passkeys[0])).toMatchObject({
      name: 'iPhone · Safari',
      synced: true,
    });

    expect(eventTypes()).toEqual([
      'auth.passkey_added',
      'auth.recovery_codes_created',
      'auth.login',
    ]);
    expect(db.select().from(events).all()[2]).toMatchObject({
      tz: 'Asia/Kolkata',
      payload: { method: 'setup' },
    });

    // Codes and tokens are stored only as hashes.
    const raw = JSON.stringify(db.$client.prepare('SELECT * FROM recovery_codes').all());
    for (const c of codes) expect(raw).not.toContain(c.replace(/-/g, ''));
    expect(raw).toContain('$argon2id$');
    expect(JSON.stringify(db.select().from(sessions).all())).not.toContain(cookie);
  });

  it('cannot run twice', async () => {
    await setup();
    const res = await call({
      method: 'POST',
      url: '/api/auth/setup/options',
      body: { token: SETUP_TOKEN },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'setup_done' });
  });

  it('refuses a reused or unknown challenge', async () => {
    const res = await call({
      method: 'POST',
      url: '/api/auth/setup/verify',
      body: { token: SETUP_TOKEN, response: { id: 'x', challenge: 'made-up' } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'verification_failed' });
  });
});

describe('passkey sign-in', () => {
  beforeEach(() => start());

  it('signs in, updates the counter and logs auth.login', async () => {
    await setup();
    const res = await login();
    expect(res.statusCode).toBe(200);
    const cookie = sessionCookie(res)!;
    expect((await call({ url: '/api/auth/state', cookie })).json().signedIn).toBe(true);
    const cred = db.select().from(credentials).get()!;
    expect(cred.counter).toBe(1);
    expect(cred.lastUsedAt).toBe(clock.toISOString());
    const last = db.select().from(events).all().at(-1)!;
    expect(last).toMatchObject({ type: 'auth.login', payload: { method: 'passkey' } });
  });

  it('refuses unknown credentials and replayed challenges', async () => {
    await setup();
    expect((await login('someone-else')).statusCode).toBe(401);

    const opts = await call({ method: 'POST', url: '/api/auth/login/options' });
    const body = { response: { id: 'cred-iphone', challenge: opts.json().challenge } };
    expect((await call({ method: 'POST', url: '/api/auth/login/verify', body })).statusCode).toBe(
      200,
    );
    const replay = await call({ method: 'POST', url: '/api/auth/login/verify', body });
    expect(replay.statusCode).toBe(401);
    expect(replay.json()).toEqual({ error: 'verification_failed' });
  });

  it('refuses sign-in before setup', async () => {
    const res = await call({ method: 'POST', url: '/api/auth/login/options' });
    expect(res.json()).toEqual({ error: 'setup_required' });
  });

  it('ignores a tampered cookie', async () => {
    const { cookie } = await setup();
    const tampered = `${cookie.slice(0, -2)}xx`;
    expect((await call({ url: '/api/auth/passkeys', cookie: tampered })).statusCode).toBe(401);
  });
});

describe('recovery codes', () => {
  beforeEach(() => start());

  it('a code signs in once and forces registering a new passkey', async () => {
    const { codes } = await setup();
    const res = await call({ method: 'POST', url: '/api/auth/recovery', body: { code: codes[3] } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, remaining: 9 });
    const cookie = sessionCookie(res)!;

    expect((await call({ url: '/api/auth/state', cookie })).json()).toEqual({
      setupRequired: false,
      signedIn: true,
      needsPasskey: true,
    });
    const blocked = await call({ url: '/api/auth/passkeys', cookie });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json()).toEqual({ error: 'passkey_required' });

    const added = await addPasskey(cookie, 'cred-new-phone', 'New iPhone');
    expect(added.statusCode).toBe(200);
    expect(added.json()).toMatchObject({ name: 'New iPhone' });
    expect((await call({ url: '/api/auth/state', cookie })).json().needsPasskey).toBe(false);
    expect((await call({ url: '/api/auth/passkeys', cookie })).json()).toHaveLength(2);

    // Single use.
    const again = await call({
      method: 'POST',
      url: '/api/auth/recovery',
      body: { code: codes[3] },
    });
    expect(again.statusCode).toBe(401);
    expect(again.json()).toEqual({ error: 'bad_code' });
    expect(
      db
        .select()
        .from(events)
        .all()
        .find((e) => e.payload && (e.payload as { method?: string }).method === 'recovery')?.type,
    ).toBe('auth.login');
  });

  it('accepts lower case without dashes and rejects junk', async () => {
    const { codes } = await setup();
    const loose = codes[0]!.toLowerCase().replace(/-/g, ' ');
    expect(
      (await call({ method: 'POST', url: '/api/auth/recovery', body: { code: loose } })).statusCode,
    ).toBe(200);
    expect(
      (await call({ method: 'POST', url: '/api/auth/recovery', body: { code: 'hello' } }))
        .statusCode,
    ).toBe(401);
    expect((await call({ method: 'POST', url: '/api/auth/recovery', body: {} })).statusCode).toBe(
      400,
    );
  });

  it('regenerating replaces the old set', async () => {
    const { cookie, codes } = await setup();
    const status = await call({ url: '/api/auth/recovery-codes', cookie });
    expect(status.json()).toMatchObject({ total: 10, remaining: 10 });

    const fresh = await call({ method: 'POST', url: '/api/auth/recovery-codes', cookie });
    const newCodes = recoveryCodesResponseSchema.parse(fresh.json()).recoveryCodes;
    expect(newCodes).not.toEqual(codes);
    expect(
      (await call({ method: 'POST', url: '/api/auth/recovery', body: { code: codes[0] } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await call({ method: 'POST', url: '/api/auth/recovery', body: { code: newCodes[0] } }))
        .statusCode,
    ).toBe(200);
    expect((await call({ url: '/api/auth/recovery-codes', cookie })).json()).toMatchObject({
      total: 10,
      remaining: 9,
    });
  });
});

describe('devices and sessions', () => {
  beforeEach(() => start());

  it('adds, renames and removes passkeys but never the last one', async () => {
    const { cookie } = await setup();
    const [only] = (await call({ url: '/api/auth/passkeys', cookie })).json();
    const last = await call({ method: 'DELETE', url: `/api/auth/passkeys/${only.id}`, cookie });
    expect(last.statusCode).toBe(409);
    expect(last.json()).toEqual({ error: 'last_passkey' });

    const laptop = (await addPasskey(cookie, 'cred-laptop')).json();
    const renamed = await call({
      method: 'PATCH',
      url: `/api/auth/passkeys/${laptop.id}`,
      cookie,
      body: { name: 'Work laptop' },
    });
    expect(renamed.json().name).toBe('Work laptop');

    expect(
      (await call({ method: 'DELETE', url: `/api/auth/passkeys/${laptop.id}`, cookie })).statusCode,
    ).toBe(200);
    expect((await login('cred-laptop')).statusCode).toBe(401);
    expect((await call({ url: '/api/auth/passkeys', cookie })).json()).toHaveLength(1);
    expect(eventTypes()).toContain('auth.passkey_removed');
  });

  it('lists sessions with the current one marked and revokes others', async () => {
    const { cookie } = await setup();
    const other = sessionCookie(await login())!;
    const list = (await call({ url: '/api/auth/sessions', cookie })).json();
    expect(list).toHaveLength(2);
    for (const s of list) sessionSchema.parse(s);
    const mine = list.find((s: { current: boolean }) => s.current);
    expect(mine.method).toBe('setup');
    const theirs = list.find((s: { current: boolean }) => !s.current);

    const res = await call({ method: 'DELETE', url: `/api/auth/sessions/${theirs.id}`, cookie });
    expect(res.statusCode).toBe(200);
    expect((await call({ url: '/api/auth/passkeys', cookie: other })).statusCode).toBe(401);
    expect((await call({ url: '/api/auth/passkeys', cookie })).statusCode).toBe(200);
  });

  it('sign out revokes the session and clears the cookie', async () => {
    const { cookie } = await setup();
    const res = await call({ method: 'POST', url: '/api/auth/logout', cookie });
    expect(res.statusCode).toBe(200);
    expect(sessionCookie(res)).toBeUndefined();
    expect(String(res.headers['set-cookie'])).toMatch(new RegExp(`${SESSION_COOKIE}=;`));
    expect((await call({ url: '/api/auth/state', cookie })).json().signedIn).toBe(false);
  });

  it('sessions slide for 30 days from the last use', async () => {
    const { cookie } = await setup();
    clock = new Date(clock.getTime() + 29 * DAY);
    const used = await call({ url: '/api/auth/passkeys', cookie });
    expect(used.statusCode).toBe(200);
    expect(sessionCookie(used)).toBe(cookie); // re-sent with a fresh Max-Age

    clock = new Date(clock.getTime() + 29 * DAY);
    expect((await call({ url: '/api/auth/passkeys', cookie })).statusCode).toBe(200);

    clock = new Date(clock.getTime() + 31 * DAY);
    expect((await call({ url: '/api/auth/passkeys', cookie })).statusCode).toBe(401);
  });

  it('refuses writes from another origin', async () => {
    const { cookie } = await setup();
    const res = await call({
      method: 'POST',
      url: '/api/auth/recovery-codes',
      cookie,
      headers: { origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'bad_origin' });
    const ok = await call({
      method: 'POST',
      url: '/api/auth/logout',
      cookie,
      headers: { origin: ORIGIN },
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe('rate limiting', () => {
  beforeEach(() => start({ strict: 5, normal: 30 }));

  it('limits recovery-code guesses to 5 a minute', async () => {
    await setup();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await call({
        method: 'POST',
        url: '/api/auth/recovery',
        body: { code: 'AAAA-AAAA-AAAA' },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
  });
});
