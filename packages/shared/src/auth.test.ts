import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET,
  RECOVERY_CODE_GROUPS,
  SESSION_TTL_MS,
  SETUP_TOKEN_GROUPS,
  codeBytesNeeded,
  describeDevice,
  generateCode,
  isValidTimeZone,
  normalizeCode,
  sessionExpiry,
  shouldTouchSession,
} from './auth.js';
import { newId } from './ids.js';

const bytes = (n: number, start = 0) => Uint8Array.from({ length: n }, (_, i) => start + i);

describe('generateCode', () => {
  it('makes a dashed recovery code from the Crockford alphabet', () => {
    const code = generateCode(bytes(codeBytesNeeded(RECOVERY_CODE_GROUPS)), RECOVERY_CODE_GROUPS);
    expect(code).toBe('0123-4567-89AB');
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  });

  it('maps every byte into the alphabet without I, L, O or U', () => {
    const code = generateCode(bytes(16, 240), SETUP_TOKEN_GROUPS);
    expect(code.split('-')).toHaveLength(4);
    for (const ch of code.replace(/-/g, '')) expect(CODE_ALPHABET).toContain(ch);
    expect(CODE_ALPHABET).not.toMatch(/[ILOU]/);
  });

  it('refuses too few random bytes', () => {
    expect(() => generateCode(bytes(3), RECOVERY_CODE_GROUPS)).toThrow();
  });
});

describe('normalizeCode', () => {
  it('ignores case, spaces and dashes', () => {
    expect(normalizeCode(' 7kqm 2xrt-9hca ', 3)).toBe('7KQM2XRT9HCA');
  });

  it('reads O as 0 and I or L as 1', () => {
    expect(normalizeCode('OIL0-0000-0000', 3)).toBe('011000000000');
  });

  it('rejects wrong lengths and characters outside the alphabet', () => {
    expect(normalizeCode('7KQM-2XRT', 3)).toBeNull();
    expect(normalizeCode('7KQM-2XRT-9HCU', 3)).toBeNull();
    expect(normalizeCode('7KQM-2XRT-9HC!', 3)).toBeNull();
  });
});

describe('session expiry', () => {
  it('slides 30 days from the last use', () => {
    const now = new Date('2026-11-23T10:00:00Z');
    expect(sessionExpiry(now).getTime() - now.getTime()).toBe(SESSION_TTL_MS);
    expect(sessionExpiry(now).toISOString()).toBe('2026-12-23T10:00:00.000Z');
  });

  it('touches at most every five minutes', () => {
    const seen = new Date('2026-11-23T10:00:00Z');
    expect(shouldTouchSession(seen, new Date('2026-11-23T10:04:59Z'))).toBe(false);
    expect(shouldTouchSession(seen, new Date('2026-11-23T10:05:00Z'))).toBe(true);
  });
});

describe('describeDevice', () => {
  it('names common devices and browsers', () => {
    expect(
      describeDevice(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('iPhone · Safari');
    expect(
      describeDevice(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0',
      ),
    ).toBe('Windows PC · Edge');
    expect(
      describeDevice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ),
    ).toBe('Mac · Chrome');
    expect(describeDevice(undefined)).toBe('Unknown device');
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects junk', () => {
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true);
    expect(isValidTimeZone('Not/AZone')).toBe(false);
  });
});

describe('newId', () => {
  it('returns sortable 26-character ULIDs', () => {
    const a = newId();
    const b = newId();
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a.length).toBe(26);
    expect(a < b || a.slice(0, 10) === b.slice(0, 10)).toBe(true);
  });
});
