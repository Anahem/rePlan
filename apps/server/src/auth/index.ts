import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import {
  APP_NAME,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_GROUPS,
  SESSION_TTL_MS,
  SETUP_TOKEN_GROUPS,
  TZ_HEADER,
  describeDevice,
  isValidTimeZone,
  loginVerifyBodySchema,
  newId,
  normalizeCode,
  passkeyRenameBodySchema,
  passkeyVerifyBodySchema,
  recoveryBodySchema,
  sessionExpiry,
  setupOptionsBodySchema,
  setupVerifyBodySchema,
  shouldTouchSession,
  type AuthEventType,
  type AuthState,
  type Passkey,
  type RecoveryCodesResponse,
  type RecoveryStatus,
  type Session,
} from '@replan/shared';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { and, asc, count, desc, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { ApiError } from '../errors.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { credentials, recoveryCodes, sessions, settings } from '../db/schema.js';
import { writeEvent } from '../events.js';
import { ChallengeStore, type ChallengePurpose } from './challenges.js';
import { hashCode, randomCode, randomToken, safeEqual, sha256, verifyCode } from './tokens.js';
import { simpleWebAuthn, type WebAuthnLib } from './webauthn.js';

export const SESSION_COOKIE = 'replan_session';

type SessionRow = typeof sessions.$inferSelect;
type CredentialRow = typeof credentials.$inferSelect;

/** Route access levels. Routes without `config.auth` need a full session. */
export type AuthLevel = 'public' | 'recovery';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in session, or null. Set for every /api request. */
    authSession: SessionRow | null;
  }
  interface FastifyContextConfig {
    /**
     * `public`: no session needed. `recovery`: a recovery-code session may call it
     * (registering a passkey). Unset: a full session is required.
     */
    auth?: AuthLevel;
  }
}

export interface RateLimits {
  /** Per minute per IP for setup and recovery-code routes (guessable secrets). */
  strict: number;
  /** Per minute per IP for every other auth route. */
  normal: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = { strict: 5, normal: 30 };

export interface AuthDeps {
  config: Config;
  db: Db;
  webauthn?: WebAuthnLib;
  rateLimits?: RateLimits;
  now?: () => Date;
}

/** Crockford-style loose form so a typed setup token tolerates case, dashes, O/0 and I/L/1. */
function looseToken(s: string): string {
  return s
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new ApiError(400, 'bad_request');
  return result.data;
}

/**
 * Passkey auth (SPEC §10): first-run setup with a one-time token, passkey sign-in,
 * recovery codes, sliding sessions in an httpOnly cookie, devices and sessions
 * management. Also installs the guard that makes every other /api route require a
 * session.
 */
export async function registerAuth(app: FastifyInstance, deps: AuthDeps): Promise<void> {
  const { config, db } = deps;
  const webauthn = deps.webauthn ?? simpleWebAuthn;
  const limits = deps.rateLimits ?? DEFAULT_RATE_LIMITS;
  const now = deps.now ?? (() => new Date());
  const challenges = new ChallengeStore(() => now().getTime());

  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, { global: false });

  const strict = { rateLimit: { max: limits.strict, timeWindow: '1 minute' } };
  const normal = { rateLimit: { max: limits.normal, timeWindow: '1 minute' } };

  const cookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'strict' as const,
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
    signed: true,
  };

  // ---- helpers -------------------------------------------------------------

  const activeCredentials = (): CredentialRow[] =>
    db
      .select()
      .from(credentials)
      .where(isNull(credentials.revokedAt))
      .orderBy(asc(credentials.createdAt))
      .all();

  const setupRequired = (): boolean =>
    (db.select({ n: count() }).from(credentials).where(isNull(credentials.revokedAt)).get()?.n ??
      0) === 0;

  const tzOf = (req: FastifyRequest): string => {
    const tz = req.headers[TZ_HEADER];
    return typeof tz === 'string' && isValidTimeZone(tz) ? tz : config.DEFAULT_TZ;
  };

  const event = (
    req: FastifyRequest,
    type: AuthEventType,
    entityType: string,
    entityId: string | null,
    payload: Record<string, unknown> = {},
    tx: Pick<Db, 'insert'> = db,
  ) => writeEvent(tx, { type, entityType, entityId, payload, tz: tzOf(req), at: now() });

  /** Random WebAuthn user handle, created once (a passkey's account ID). */
  const userHandle = (): Uint8Array<ArrayBuffer> => {
    const key = 'auth.user_handle';
    let row = db.select().from(settings).where(eq(settings.key, key)).get();
    if (!row) {
      db.insert(settings).values({ key, value: randomToken() }).onConflictDoNothing().run();
      row = db.select().from(settings).where(eq(settings.key, key)).get();
    }
    return new Uint8Array(Buffer.from(String(row!.value), 'base64url'));
  };

  function createSession(
    req: FastifyRequest,
    reply: FastifyReply,
    method: SessionRow['method'],
    credentialId: string | null,
    tx: Pick<Db, 'insert'> = db,
  ): SessionRow {
    const token = randomToken();
    const at = now();
    const row: SessionRow = {
      id: newId(),
      tokenHash: sha256(token),
      method,
      credentialId,
      needsPasskey: method === 'recovery',
      userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
      createdAt: at.toISOString(),
      lastSeenAt: at.toISOString(),
      expiresAt: sessionExpiry(at).toISOString(),
      revokedAt: null,
    };
    tx.insert(sessions).values(row).run();
    reply.setCookie(SESSION_COOKIE, token, cookieOptions);
    return row;
  }

  function loadSession(req: FastifyRequest, reply: FastifyReply): SessionRow | null {
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const unsigned = req.unsignCookie(raw);
    const clear = () => {
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return null;
    };
    if (!unsigned.valid || !unsigned.value) return clear();
    const row = db
      .select()
      .from(sessions)
      .where(and(eq(sessions.tokenHash, sha256(unsigned.value)), isNull(sessions.revokedAt)))
      .get();
    const at = now();
    if (!row || new Date(row.expiresAt) <= at) return clear();
    // Sliding expiry: each use pushes it 30 days out (written at most every 5 minutes).
    if (shouldTouchSession(new Date(row.lastSeenAt), at)) {
      row.lastSeenAt = at.toISOString();
      row.expiresAt = sessionExpiry(at).toISOString();
      db.update(sessions)
        .set({ lastSeenAt: row.lastSeenAt, expiresAt: row.expiresAt })
        .where(eq(sessions.id, row.id))
        .run();
      reply.setCookie(SESSION_COOKIE, unsigned.value, cookieOptions);
    }
    return row;
  }

  const registrationOptions = async (exclude: CredentialRow[]) =>
    webauthn.generateRegistrationOptions({
      rpName: APP_NAME,
      rpID: config.RP_ID,
      userName: APP_NAME,
      userDisplayName: APP_NAME,
      userID: userHandle(),
      attestationType: 'none',
      excludeCredentials: exclude.map((c) => ({ id: c.credentialId, transports: c.transports })),
      // Discoverable credential with Face ID / Touch ID / device PIN.
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });

  async function verifyRegistration(
    req: FastifyRequest,
    response: Record<string, unknown>,
    purpose: ChallengePurpose,
    sessionId: string | null,
  ) {
    try {
      const result = await webauthn.verifyRegistrationResponse({
        response: response as unknown as RegistrationResponseJSON,
        expectedChallenge: (c) => challenges.consume(c, purpose, sessionId),
        expectedOrigin: config.ORIGIN,
        expectedRPID: config.RP_ID,
        requireUserVerification: true,
      });
      if (result.verified) return result.registrationInfo;
    } catch (err) {
      req.log.info({ err }, 'passkey registration failed');
    }
    throw new ApiError(400, 'verification_failed');
  }

  function insertCredential(
    req: FastifyRequest,
    info: Awaited<ReturnType<typeof verifyRegistration>>,
    name: string | undefined,
    tx: Pick<Db, 'insert'>,
  ): CredentialRow {
    const row: CredentialRow = {
      id: newId(),
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey),
      counter: info.credential.counter,
      transports: info.credential.transports ?? [],
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
      name: name ?? describeDevice(req.headers['user-agent']),
      createdAt: now().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
    };
    tx.insert(credentials).values(row).run();
    return row;
  }

  /** Makes 10 new codes. Returns the plain codes (shown once) and their hashes. */
  async function makeRecoveryCodes() {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
      randomCode(RECOVERY_CODE_GROUPS),
    );
    const hashes = await Promise.all(
      codes.map((c) => hashCode(normalizeCode(c, RECOVERY_CODE_GROUPS)!)),
    );
    return { codes, hashes };
  }

  function storeRecoveryCodes(hashes: string[], tx: Pick<Db, 'insert' | 'update'>): string {
    const at = now().toISOString();
    tx.update(recoveryCodes)
      .set({ revokedAt: at })
      .where(and(isNull(recoveryCodes.usedAt), isNull(recoveryCodes.revokedAt)))
      .run();
    const batchId = newId();
    tx.insert(recoveryCodes)
      .values(hashes.map((codeHash) => ({ id: newId(), batchId, codeHash, createdAt: at })))
      .run();
    return batchId;
  }

  const toPasskey = (c: CredentialRow): Passkey => ({
    id: c.id,
    name: c.name,
    createdAt: c.createdAt,
    lastUsedAt: c.lastUsedAt,
    synced: c.deviceType === 'multiDevice',
  });

  // ---- first-run setup token ----------------------------------------------

  let setupToken: string | null = null;
  if (setupRequired()) {
    setupToken = config.SETUP_TOKEN ?? randomCode(SETUP_TOKEN_GROUPS);
    // Printed at warn level so it shows with any LOG_LEVEL except silent (SPEC §10).
    app.log.warn(
      `No passkey registered yet. Open ${config.ORIGIN}/setup and enter the setup token: ${setupToken}`,
    );
  }

  const checkSetupToken = (token: string) => {
    if (!setupRequired() || setupToken === null) throw new ApiError(409, 'setup_done');
    if (!safeEqual(looseToken(token), looseToken(setupToken))) {
      throw new ApiError(401, 'bad_token');
    }
  };

  // ---- guard: every /api route needs a session unless marked public ---------

  app.decorateRequest('authSession', null);

  app.addHook('onRequest', async (req, reply) => {
    req.authSession = null;
    if (req.url !== '/api' && !req.url.startsWith('/api/')) return;

    // CSRF defence in depth on top of SameSite=Strict: refuse writes from other origins.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== config.ORIGIN) {
        return reply.code(403).send({ error: 'bad_origin' });
      }
    }

    req.authSession = loadSession(req, reply);
    if (req.is404) return;
    const level = req.routeOptions.config.auth;
    if (level === 'public') return;
    if (!req.authSession) return reply.code(401).send({ error: 'unauthorized' });
    if (req.authSession.needsPasskey && level !== 'recovery') {
      return reply.code(403).send({ error: 'passkey_required' });
    }
  });

  // ---- public routes ---------------------------------------------------------

  app.get(
    '/api/auth/state',
    { config: { auth: 'public', ...normal } },
    async (req): Promise<AuthState> => ({
      setupRequired: setupRequired(),
      signedIn: req.authSession !== null,
      needsPasskey: req.authSession?.needsPasskey ?? false,
    }),
  );

  app.post('/api/auth/setup/options', { config: { auth: 'public', ...strict } }, async (req) => {
    const { token } = parseBody(setupOptionsBodySchema, req.body);
    checkSetupToken(token);
    const options = await registrationOptions([]);
    challenges.add(options.challenge, 'setup');
    return options;
  });

  app.post(
    '/api/auth/setup/verify',
    { config: { auth: 'public', ...strict } },
    async (req, reply): Promise<RecoveryCodesResponse> => {
      const body = parseBody(setupVerifyBodySchema, req.body);
      checkSetupToken(body.token);
      const info = await verifyRegistration(req, body.response, 'setup', null);
      const { codes, hashes } = await makeRecoveryCodes();
      db.transaction((tx) => {
        const cred = insertCredential(req, info, body.name, tx);
        const batchId = storeRecoveryCodes(hashes, tx);
        const session = createSession(req, reply, 'setup', cred.id, tx);
        event(
          req,
          'auth.passkey_added',
          'credential',
          cred.id,
          { name: cred.name, setup: true },
          tx,
        );
        event(req, 'auth.recovery_codes_created', 'recovery_codes', batchId, {}, tx);
        event(req, 'auth.login', 'session', session.id, { method: 'setup' }, tx);
      });
      setupToken = null;
      return { recoveryCodes: codes };
    },
  );

  app.post('/api/auth/login/options', { config: { auth: 'public', ...normal } }, async () => {
    if (setupRequired()) throw new ApiError(409, 'setup_required');
    // Empty allowCredentials: the device offers its discoverable passkey for this site,
    // or the "use a phone" QR flow on a laptop.
    const options = await webauthn.generateAuthenticationOptions({
      rpID: config.RP_ID,
      userVerification: 'required',
    });
    challenges.add(options.challenge, 'login');
    return options;
  });

  app.post(
    '/api/auth/login/verify',
    { config: { auth: 'public', ...normal } },
    async (req, reply) => {
      const { response } = parseBody(loginVerifyBodySchema, req.body);
      const credentialId = typeof response.id === 'string' ? response.id : '';
      const cred = db
        .select()
        .from(credentials)
        .where(and(eq(credentials.credentialId, credentialId), isNull(credentials.revokedAt)))
        .get();
      if (!cred) throw new ApiError(401, 'unknown_credential');

      let info;
      try {
        const result = await webauthn.verifyAuthenticationResponse({
          response: response as unknown as AuthenticationResponseJSON,
          expectedChallenge: (c) => challenges.consume(c, 'login'),
          expectedOrigin: config.ORIGIN,
          expectedRPID: config.RP_ID,
          credential: {
            id: cred.credentialId,
            publicKey: new Uint8Array(cred.publicKey),
            counter: cred.counter,
            transports: cred.transports,
          },
          requireUserVerification: true,
        });
        if (result.verified) info = result.authenticationInfo;
      } catch (err) {
        req.log.info({ err }, 'passkey sign-in failed');
      }
      if (!info) throw new ApiError(401, 'verification_failed');

      db.transaction((tx) => {
        tx.update(credentials)
          .set({
            counter: info.newCounter,
            backedUp: info.credentialBackedUp,
            lastUsedAt: now().toISOString(),
          })
          .where(eq(credentials.id, cred.id))
          .run();
        const session = createSession(req, reply, 'passkey', cred.id, tx);
        event(
          req,
          'auth.login',
          'session',
          session.id,
          { method: 'passkey', credential: cred.id },
          tx,
        );
      });
      return { ok: true };
    },
  );

  app.post('/api/auth/recovery', { config: { auth: 'public', ...strict } }, async (req, reply) => {
    const body = parseBody(recoveryBodySchema, req.body);
    if (setupRequired()) throw new ApiError(409, 'setup_required');
    const code = normalizeCode(body.code, RECOVERY_CODE_GROUPS);
    if (!code) throw new ApiError(401, 'bad_code');

    const unused = db
      .select()
      .from(recoveryCodes)
      .where(and(isNull(recoveryCodes.usedAt), isNull(recoveryCodes.revokedAt)))
      .all();
    let match: (typeof unused)[number] | undefined;
    for (const row of unused) {
      if (await verifyCode(row.codeHash, code)) {
        match = row;
        break;
      }
    }
    if (!match) throw new ApiError(401, 'bad_code');

    const remaining = db.transaction((tx) => {
      // Conditional update: two concurrent uses of one code can't both win.
      const used = tx
        .update(recoveryCodes)
        .set({ usedAt: now().toISOString() })
        .where(and(eq(recoveryCodes.id, match.id), isNull(recoveryCodes.usedAt)))
        .run();
      if (used.changes !== 1) throw new ApiError(401, 'bad_code');
      const session = createSession(req, reply, 'recovery', null, tx);
      event(req, 'auth.login', 'session', session.id, { method: 'recovery', code: match.id }, tx);
      return unused.length - 1;
    });
    return { ok: true, remaining };
  });

  app.post('/api/auth/logout', { config: { auth: 'public', ...normal } }, async (req, reply) => {
    const s = req.authSession;
    if (s) {
      db.transaction((tx) => {
        tx.update(sessions)
          .set({ revokedAt: now().toISOString() })
          .where(eq(sessions.id, s.id))
          .run();
        event(req, 'auth.logout', 'session', s.id, {}, tx);
      });
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // ---- adding a passkey (allowed for recovery sessions) ----------------------

  app.post(
    '/api/auth/passkeys/options',
    { config: { auth: 'recovery', ...normal } },
    async (req) => {
      const options = await registrationOptions(activeCredentials());
      challenges.add(options.challenge, 'register', req.authSession!.id);
      return options;
    },
  );

  app.post(
    '/api/auth/passkeys/verify',
    { config: { auth: 'recovery', ...normal } },
    async (req): Promise<Passkey> => {
      const body = parseBody(passkeyVerifyBodySchema, req.body);
      const session = req.authSession!;
      const info = await verifyRegistration(req, body.response, 'register', session.id);
      const existing = db
        .select({ id: credentials.id })
        .from(credentials)
        .where(eq(credentials.credentialId, info.credential.id))
        .get();
      if (existing) throw new ApiError(409, 'verification_failed');
      const cred = db.transaction((tx) => {
        const row = insertCredential(req, info, body.name, tx);
        if (session.needsPasskey) {
          tx.update(sessions)
            .set({ needsPasskey: false, credentialId: row.id })
            .where(eq(sessions.id, session.id))
            .run();
        }
        event(req, 'auth.passkey_added', 'credential', row.id, { name: row.name }, tx);
        return row;
      });
      return toPasskey(cred);
    },
  );

  // ---- devices, sessions and recovery codes (full session) -----------------

  app.get('/api/auth/passkeys', { config: normal }, async (): Promise<Passkey[]> =>
    activeCredentials().map(toPasskey),
  );

  app.patch<{ Params: { id: string } }>(
    '/api/auth/passkeys/:id',
    { config: normal },
    async (req): Promise<Passkey> => {
      const { name } = parseBody(passkeyRenameBodySchema, req.body);
      const cred = activeCredentials().find((c) => c.id === req.params.id);
      if (!cred) throw new ApiError(404, 'not_found');
      db.transaction((tx) => {
        tx.update(credentials).set({ name }).where(eq(credentials.id, cred.id)).run();
        event(
          req,
          'auth.passkey_renamed',
          'credential',
          cred.id,
          { from: cred.name, to: name },
          tx,
        );
      });
      return toPasskey({ ...cred, name });
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/auth/passkeys/:id',
    { config: normal },
    async (req) => {
      const active = activeCredentials();
      const cred = active.find((c) => c.id === req.params.id);
      if (!cred) throw new ApiError(404, 'not_found');
      // Removing the last passkey would leave only recovery codes; refuse.
      if (active.length === 1) throw new ApiError(409, 'last_passkey');
      db.transaction((tx) => {
        tx.update(credentials)
          .set({ revokedAt: now().toISOString() })
          .where(eq(credentials.id, cred.id))
          .run();
        event(req, 'auth.passkey_removed', 'credential', cred.id, { name: cred.name }, tx);
      });
      return { ok: true };
    },
  );

  app.get('/api/auth/sessions', { config: normal }, async (req): Promise<Session[]> => {
    const rows = db
      .select()
      .from(sessions)
      .where(and(isNull(sessions.revokedAt), gt(sessions.expiresAt, now().toISOString())))
      .orderBy(desc(sessions.lastSeenAt))
      .all();
    return rows.map((s) => ({
      id: s.id,
      device: describeDevice(s.userAgent ?? undefined),
      method: s.method,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      current: s.id === req.authSession?.id,
    }));
  });

  app.delete<{ Params: { id: string } }>(
    '/api/auth/sessions/:id',
    { config: normal },
    async (req, reply) => {
      const target = db
        .select()
        .from(sessions)
        .where(and(eq(sessions.id, req.params.id), isNull(sessions.revokedAt)))
        .get();
      if (!target) throw new ApiError(404, 'not_found');
      db.transaction((tx) => {
        tx.update(sessions)
          .set({ revokedAt: now().toISOString() })
          .where(eq(sessions.id, target.id))
          .run();
        event(req, 'auth.session_revoked', 'session', target.id, {}, tx);
      });
      if (target.id === req.authSession?.id) reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return { ok: true };
    },
  );

  app.get('/api/auth/recovery-codes', { config: normal }, async (): Promise<RecoveryStatus> => {
    // ULIDs sort by time, so the highest batch ID is the current set.
    const latest = db
      .select({ batchId: recoveryCodes.batchId, createdAt: recoveryCodes.createdAt })
      .from(recoveryCodes)
      .orderBy(desc(recoveryCodes.batchId))
      .limit(1)
      .get();
    if (!latest) return { total: 0, remaining: 0, createdAt: null };
    const batch = db
      .select()
      .from(recoveryCodes)
      .where(eq(recoveryCodes.batchId, latest.batchId))
      .all();
    return {
      total: batch.length,
      remaining: batch.filter((c) => c.usedAt === null && c.revokedAt === null).length,
      createdAt: latest.createdAt,
    };
  });

  app.post(
    '/api/auth/recovery-codes',
    { config: strict },
    async (req): Promise<RecoveryCodesResponse> => {
      const { codes, hashes } = await makeRecoveryCodes();
      db.transaction((tx) => {
        const batchId = storeRecoveryCodes(hashes, tx);
        event(req, 'auth.recovery_codes_created', 'recovery_codes', batchId, {}, tx);
      });
      return { recoveryCodes: codes };
    },
  );
}
