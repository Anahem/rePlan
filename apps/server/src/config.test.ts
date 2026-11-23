import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies defaults and binds to localhost', () => {
    const config = loadConfig({});
    expect(config.HOST).toBe('127.0.0.1');
    expect(config.PORT).toBe(8080);
    expect(config.DEFAULT_TZ).toBe('Europe/London');
  });

  it('treats empty strings as unset', () => {
    expect(loadConfig({ ANTHROPIC_API_KEY: '', PORT: '' }).ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('rejects invalid values with a readable error', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
  });

  it('defaults the origin to the Vite dev server and derives RP_ID from it', () => {
    const config = loadConfig({});
    expect(config.ORIGIN).toBe('http://localhost:5173');
    expect(config.RP_ID).toBe('localhost');
    expect(config.SESSION_SECRET.length).toBeGreaterThanOrEqual(32);
  });

  it('requires ORIGIN and a long SESSION_SECRET in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/ORIGIN is required/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        ORIGIN: 'https://tracker.x.ts.net',
        SESSION_SECRET: 'short',
      }),
    ).toThrow(/SESSION_SECRET/);
    const ok = loadConfig({
      NODE_ENV: 'production',
      ORIGIN: 'https://tracker.x.ts.net/',
      SESSION_SECRET: 'a'.repeat(64),
    });
    expect(ok.ORIGIN).toBe('https://tracker.x.ts.net');
    expect(ok.RP_ID).toBe('tracker.x.ts.net');
  });

  it('rejects an RP_ID that does not match ORIGIN', () => {
    expect(() => loadConfig({ ORIGIN: 'https://tracker.x.ts.net', RP_ID: 'other.net' })).toThrow(
      /RP_ID/,
    );
    expect(loadConfig({ ORIGIN: 'https://tracker.x.ts.net', RP_ID: 'x.ts.net' }).RP_ID).toBe(
      'x.ts.net',
    );
  });

  it('refuses a fixed SETUP_TOKEN in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        ORIGIN: 'https://tracker.x.ts.net',
        SESSION_SECRET: 'a'.repeat(64),
        SETUP_TOKEN: 'x',
      }),
    ).toThrow(/SETUP_TOKEN/);
  });

  it('refuses the mock AI in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        ORIGIN: 'https://tracker.x.ts.net',
        SESSION_SECRET: 'a'.repeat(64),
        AI_MOCK: '1',
      }),
    ).toThrow(/AI_MOCK/);
  });

  it('needs both price overrides or neither', () => {
    expect(() => loadConfig({ AI_PRICE_INPUT_GBP_PER_MTOK: '1' })).toThrow(/AI_PRICE/);
  });
});
