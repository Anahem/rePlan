import { WEEKDAYS, normalizeTag, type LibraryTagCount, type Weekday } from '@replan/shared';

// Pure helpers for the block builder's copy actions and tag suggestions
// (DECISIONS.md #93). They work on the builder's form state, never on the
// stored definition format, which is unchanged.

export interface SlotLike {
  uid: string;
}
export interface SessionLike {
  uid: string;
  key: string;
  name: string;
  slots: SlotLike[];
}
export type Days<T> = Record<Weekday, T[]>;

/** A deep copy with fresh form IDs. `key: ''` lets the save derive a new unique key. */
export function cloneSession<T extends SessionLike>(
  s: T,
  newUid: () => string,
  over: { key?: string; name?: string } = {},
): T {
  return {
    ...s,
    ...over,
    uid: newUid(),
    // Slot fields are only ever replaced, never mutated, so sharing arrays is safe.
    slots: s.slots.map((slot) => ({ ...slot, uid: newUid() })),
  } as T;
}

/** Inserts a copy of session `i` right after it, named "<name> copy", with a new key. */
export function duplicateSession<T extends SessionLike>(
  list: T[],
  i: number,
  newUid: () => string,
): T[] {
  const s = list[i];
  if (!s) return list;
  const copy = cloneSession(s, newUid, { key: '', name: s.name ? `${s.name} copy` : '' });
  return [...list.slice(0, i + 1), copy, ...list.slice(i + 1)];
}

/**
 * Adds a copy of `session` to the end of each target day. The copy keeps its
 * key (so "AM" is the same session on every day) unless the day already has a
 * session with that key, where a new one is derived on save.
 */
export function copySessionToDays<T extends SessionLike>(
  days: Days<T>,
  session: T,
  targets: readonly Weekday[],
  newUid: () => string,
): Days<T> {
  const next = { ...days };
  for (const d of targets) {
    const taken = next[d].some((s) => s.key && s.key === session.key);
    next[d] = [...next[d], cloneSession(session, newUid, taken ? { key: '' } : {})];
  }
  return next;
}

/** Replaces each target day's sessions with copies of day `from`'s sessions. */
export function copyDayToDays<T extends SessionLike>(
  days: Days<T>,
  from: Weekday,
  targets: readonly Weekday[],
  newUid: () => string,
): Days<T> {
  const next = { ...days };
  for (const d of targets) {
    if (d === from) continue;
    next[d] = days[from].map((s) => cloneSession(s, newUid));
  }
  return next;
}

/** Target days, other than `from`, that already have sessions (a day copy replaces them). */
export const daysWithSessions = <T>(days: Days<T>, targets: readonly Weekday[]): Weekday[] =>
  WEEKDAYS.filter((d) => targets.includes(d) && days[d].length > 0);

/**
 * Library tags to offer as tap-to-add chips: not already chosen, containing
 * the typed text, most used first. `limit` caps the list unless expanded.
 */
export function suggestTags(
  known: readonly LibraryTagCount[],
  chosen: readonly string[],
  text: string,
  limit: number,
): { shown: LibraryTagCount[]; total: number } {
  const q = normalizeTag(text);
  const all = known
    .filter((k) => !chosen.includes(k.tag) && (q === '' || k.tag.includes(q)))
    .sort((a, b) => {
      // A tag that starts with the typed text first, then by use, then A–Z.
      const pa = q !== '' && a.tag.startsWith(q) ? 0 : 1;
      const pb = q !== '' && b.tag.startsWith(q) ? 0 : 1;
      return pa - pb || b.count - a.count || a.tag.localeCompare(b.tag);
    });
  return { shown: all.slice(0, limit), total: all.length };
}

/**
 * "5: 500 mg" lines → dose steps. A line that doesn't start with a week number gets
 * week 0, which the schema refuses with the line's path.
 */
export function parseDoseSteps(text: string): { from_week: number; dose: string }[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const m = /^(?:week\s*)?(\d+)\s*[:=-]\s*(.+)$/i.exec(line);
      return m ? { from_week: Number(m[1]), dose: m[2]!.trim() } : { from_week: 0, dose: line };
    });
}
