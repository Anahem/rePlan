import crypto from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { codeBytesNeeded, generateCode } from '@replan/shared';

/** A random code such as a recovery code or the setup token. */
export function randomCode(groups: number): string {
  return generateCode(crypto.randomBytes(codeBytesNeeded(groups)), groups);
}

/** 32 random bytes, base64url: the session cookie value. */
export function randomToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** Session tokens are high-entropy, so a plain SHA-256 is enough to store them. */
export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// argon2id with the library defaults (19 MiB, 2 passes): OWASP's minimum
// recommendation, about 30 ms per hash on a small VPS.
export const hashCode = (normalized: string) => hash(normalized);
export const verifyCode = (stored: string, normalized: string) => verify(stored, normalized);
