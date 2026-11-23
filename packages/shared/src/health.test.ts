import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health.js';

describe('healthResponseSchema', () => {
  it('accepts a healthy response', () => {
    const value = { status: 'ok', db: 'ok', version: '0.0.0', time: new Date().toISOString() };
    expect(healthResponseSchema.parse(value)).toEqual(value);
  });

  it('rejects unknown fields and bad timestamps', () => {
    const base = { status: 'ok', db: 'ok', version: '0.0.0', time: new Date().toISOString() };
    expect(healthResponseSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(healthResponseSchema.safeParse({ ...base, time: 'yesterday' }).success).toBe(false);
  });
});
