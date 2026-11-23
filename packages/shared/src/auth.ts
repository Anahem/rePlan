import { z } from 'zod';

/** Number of recovery codes shown at setup and on regeneration (SPEC §10). */
export const RECOVERY_CODE_COUNT = 10;

/** Sliding session lifetime (SPEC §10). */
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

/** A session's expiry is pushed forward at most this often, to limit writes. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Crockford base32: no I, L, O or U, so codes survive being read aloud or
 * handwritten. 5 bits per character.
 */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Recovery codes: 3 groups of 4 characters = 60 random bits. */
export const RECOVERY_CODE_GROUPS = 3;
/** Setup token: 4 groups of 4 characters = 80 random bits. */
export const SETUP_TOKEN_GROUPS = 4;
const GROUP_LENGTH = 4;

/** Number of random bytes `generateCode` needs for `groups` groups. */
export function codeBytesNeeded(groups: number): number {
  return groups * GROUP_LENGTH;
}

/**
 * Builds a code like `7KQM-2XRT-9HCA` from random bytes (one byte per character;
 * 256 is a multiple of 32, so there is no modulo bias).
 */
export function generateCode(bytes: Uint8Array, groups: number): string {
  const length = groups * GROUP_LENGTH;
  if (bytes.length < length) throw new Error(`need ${length} random bytes`);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[bytes[i]! % 32];
  }
  return formatCode(out);
}

/** Inserts a dash every 4 characters. */
export function formatCode(normalized: string): string {
  return normalized.match(/.{1,4}/g)?.join('-') ?? '';
}

/**
 * Normalises a typed code: case-insensitive, ignores spaces and dashes, and reads
 * O as 0 and I/L as 1 (Crockford). Returns null if it can't be a valid code of
 * `groups` groups.
 */
export function normalizeCode(input: string, groups: number): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== groups * GROUP_LENGTH) return null;
  for (const ch of cleaned) {
    if (!CODE_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

/** Whether a session last extended at `lastSeenAt` should be extended now. */
export function shouldTouchSession(lastSeenAt: Date, now: Date): boolean {
  return now.getTime() - lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS;
}

/** New expiry for a session used at `now`. */
export function sessionExpiry(now: Date): Date {
  return new Date(now.getTime() + SESSION_TTL_MS);
}

/**
 * A short label for a device from its user agent, e.g. "iPhone · Safari".
 * Used as the default passkey name and in the sessions list.
 */
export function describeDevice(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  let device = 'Unknown device';
  if (/iPhone/.test(ua)) device = 'iPhone';
  else if (/iPad/.test(ua)) device = 'iPad';
  else if (/Android/.test(ua)) device = 'Android';
  else if (/Macintosh|Mac OS X/.test(ua)) device = 'Mac';
  else if (/Windows/.test(ua)) device = 'Windows PC';
  else if (/CrOS/.test(ua)) device = 'Chromebook';
  else if (/Linux/.test(ua)) device = 'Linux PC';

  let browser = '';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';

  return browser ? `${device} · ${browser}` : device;
}

/** Whether `tz` is an IANA time zone the runtime knows. */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// API shapes (SPEC §10). WebAuthn payloads are passed through as JSON and
// validated by @simplewebauthn/server.

/** Request header carrying the device's IANA time zone, stored on events. */
export const TZ_HEADER = 'x-timezone';

/** Events written by M1. M2 adds the rest of SPEC §3's list. */
export const AUTH_EVENT_TYPES = [
  'auth.login',
  'auth.logout',
  'auth.passkey_added',
  'auth.passkey_renamed',
  'auth.passkey_removed',
  'auth.session_revoked',
  'auth.recovery_codes_created',
] as const;
export type AuthEventType = (typeof AUTH_EVENT_TYPES)[number];

export const authStateSchema = z.strictObject({
  /** No passkey is registered yet: the app shows /setup. */
  setupRequired: z.boolean(),
  signedIn: z.boolean(),
  /** Signed in with a recovery code: a new passkey must be registered first. */
  needsPasskey: z.boolean(),
});
export type AuthState = z.infer<typeof authStateSchema>;

const passkeyName = z.string().trim().min(1).max(60);
const webauthnJson = z.record(z.string(), z.unknown());

export const setupOptionsBodySchema = z.strictObject({ token: z.string().min(1).max(100) });
export const setupVerifyBodySchema = z.strictObject({
  token: z.string().min(1).max(100),
  response: webauthnJson,
  name: passkeyName.optional(),
});
export const loginVerifyBodySchema = z.strictObject({ response: webauthnJson });
export const recoveryBodySchema = z.strictObject({ code: z.string().min(1).max(100) });
export const passkeyVerifyBodySchema = z.strictObject({
  response: webauthnJson,
  name: passkeyName.optional(),
});
export const passkeyRenameBodySchema = z.strictObject({ name: passkeyName });

export const recoveryCodesResponseSchema = z.strictObject({
  recoveryCodes: z.array(z.string()).length(RECOVERY_CODE_COUNT),
});
export type RecoveryCodesResponse = z.infer<typeof recoveryCodesResponseSchema>;

export const recoveryStatusSchema = z.strictObject({
  total: z.number().int(),
  remaining: z.number().int(),
  createdAt: z.string().nullable(),
});
export type RecoveryStatus = z.infer<typeof recoveryStatusSchema>;

export const passkeySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  /** Synced passkey (e.g. iCloud Keychain) rather than bound to one device. */
  synced: z.boolean(),
});
export type Passkey = z.infer<typeof passkeySchema>;

export const sessionSchema = z.strictObject({
  id: z.string(),
  device: z.string(),
  method: z.enum(['setup', 'passkey', 'recovery']),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  current: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

/** Error codes returned as `{ error }` by the auth API. */
export type AuthErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'passkey_required'
  | 'bad_origin'
  | 'setup_done'
  | 'setup_required'
  | 'bad_token'
  | 'bad_code'
  | 'verification_failed'
  | 'unknown_credential'
  | 'last_passkey'
  | 'not_found';
