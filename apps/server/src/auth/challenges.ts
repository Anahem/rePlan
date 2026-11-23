/** Short-lived WebAuthn challenges, kept in memory (one user, one server process). */

export type ChallengePurpose = 'setup' | 'login' | 'register';

interface Pending {
  purpose: ChallengePurpose;
  /** For `register`: the session that asked, so another session can't use it. */
  sessionId: string | null;
  expiresAt: number;
}

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 100;

export class ChallengeStore {
  readonly #pending = new Map<string, Pending>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  add(challenge: string, purpose: ChallengePurpose, sessionId: string | null = null): void {
    this.#prune();
    // Bounded, so unauthenticated option requests can't grow memory without limit.
    while (this.#pending.size >= MAX_PENDING) {
      const oldest = this.#pending.keys().next().value;
      if (oldest === undefined) break;
      this.#pending.delete(oldest);
    }
    this.#pending.set(challenge, {
      purpose,
      sessionId,
      expiresAt: this.#now() + CHALLENGE_TTL_MS,
    });
  }

  /** True once for a live challenge of this purpose; it can't be used again. */
  consume(challenge: string, purpose: ChallengePurpose, sessionId: string | null = null): boolean {
    const p = this.#pending.get(challenge);
    if (!p) return false;
    this.#pending.delete(challenge);
    return p.purpose === purpose && p.sessionId === sessionId && p.expiresAt > this.#now();
  }

  #prune(): void {
    const now = this.#now();
    for (const [key, p] of this.#pending) if (p.expiresAt <= now) this.#pending.delete(key);
  }
}
