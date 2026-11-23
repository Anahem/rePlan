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
});
