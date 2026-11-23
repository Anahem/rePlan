import { describe, expect, it } from 'vitest';
import { CHALLENGE_TTL_MS, ChallengeStore } from './challenges.js';

describe('ChallengeStore', () => {
  it('consumes a challenge once, for its purpose and session only', () => {
    const store = new ChallengeStore(() => 0);
    store.add('a', 'login');
    expect(store.consume('a', 'setup')).toBe(false);
    store.add('b', 'register', 'session-1');
    expect(store.consume('b', 'register', 'session-2')).toBe(false);
    store.add('c', 'login');
    expect(store.consume('c', 'login')).toBe(true);
    expect(store.consume('c', 'login')).toBe(false);
  });

  it('expires after five minutes', () => {
    let t = 0;
    const store = new ChallengeStore(() => t);
    store.add('a', 'login');
    t = CHALLENGE_TTL_MS;
    expect(store.consume('a', 'login')).toBe(false);
  });

  it('keeps at most 100 pending challenges', () => {
    const store = new ChallengeStore(() => 0);
    for (let i = 0; i < 101; i++) store.add(`c${i}`, 'login');
    expect(store.consume('c0', 'login')).toBe(false);
    expect(store.consume('c100', 'login')).toBe(true);
  });
});
