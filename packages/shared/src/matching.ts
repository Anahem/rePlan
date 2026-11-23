import { normalizeName } from './library.js';

/** Jaro-Winkler similarity in [0, 1] (prefix scale 0.1, up to 4 characters). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatched = new Array<boolean>(a.length).fill(false);
  const bMatched = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(b.length - 1, i + window);
    for (let j = lo; j <= hi; j++) {
      if (!bMatched[j] && a[i] === b[j]) {
        aMatched[i] = bMatched[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;
  let k = 0;
  let transpositions = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  const m = matches;
  const jaro = (m / a.length + m / b.length + (m - transpositions / 2) / m) / 3;
  let prefix = 0;
  while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** SPEC §4 step 3: suggestions need a similarity of at least 0.8. */
export const SUGGESTION_THRESHOLD = 0.8;
export const MAX_SUGGESTIONS = 3;

export interface MatchCandidate {
  id: string;
  name: string;
  aliases: readonly string[];
}

export type NameMatch<T extends MatchCandidate> =
  { kind: 'match'; item: T } | { kind: 'unmatched'; suggestions: { item: T; score: number }[] };

/**
 * SPEC §4 steps 2–3: exact match on the normalised name or an alias; otherwise up
 * to 3 suggestions with Jaro-Winkler ≥ 0.8 against names and aliases, best first.
 */
export function matchName<T extends MatchCandidate>(
  name: string,
  items: readonly T[],
): NameMatch<T> {
  const wanted = normalizeName(name);
  for (const item of items) {
    if ([item.name, ...item.aliases].some((n) => normalizeName(n) === wanted)) {
      return { kind: 'match', item };
    }
  }
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const score = Math.max(
      ...[item.name, ...item.aliases].map((n) => jaroWinkler(wanted, normalizeName(n))),
    );
    if (score >= SUGGESTION_THRESHOLD)
      scored.push({ item, score: Math.round(score * 1000) / 1000 });
  }
  scored.sort((x, y) => y.score - x.score || x.item.name.localeCompare(y.item.name));
  return { kind: 'unmatched', suggestions: scored.slice(0, MAX_SUGGESTIONS) };
}

/** True if an item with `itemTags` may fill a slot with `slotTags` (it has all of them). */
export function satisfiesTags(itemTags: readonly string[], slotTags: readonly string[]): boolean {
  return slotTags.every((t) => itemTags.includes(t));
}
