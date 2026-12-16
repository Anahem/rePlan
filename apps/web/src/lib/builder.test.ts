import { WEEKDAYS, type Weekday } from '@replan/shared';
import { describe, expect, it } from 'vitest';
import {
  parseDoseSteps,
  copyDayToDays,
  copySessionToDays,
  daysWithSessions,
  duplicateSession,
  suggestTags,
  type Days,
} from './builder';

interface Slot {
  uid: string;
  key: string;
  label: string;
  tags: string[];
}
interface Session {
  uid: string;
  key: string;
  name: string;
  slots: Slot[];
}

let n = 0;
const newUid = () => `t${++n}`;
const session = (key: string, name: string, slots: string[] = ['cleanse']): Session => ({
  uid: newUid(),
  key,
  name,
  slots: slots.map((k) => ({ uid: newUid(), key: k, label: k, tags: ['cleanser'] })),
});
const emptyDays = (): Days<Session> =>
  Object.fromEntries(WEEKDAYS.map((d) => [d, []])) as unknown as Days<Session>;

describe('duplicateSession', () => {
  it('inserts a copy after the original with a new key and fresh form IDs', () => {
    const am = session('am', 'AM', ['cleanse', 'spf']);
    const other = session('pm', 'PM');
    const out = duplicateSession([am, other], 0, newUid);
    expect(out.map((s) => s.name)).toEqual(['AM', 'AM copy', 'PM']);
    const copy = out[1]!;
    expect(copy.key).toBe('');
    expect(copy.uid).not.toBe(am.uid);
    expect(copy.slots.map((s) => s.key)).toEqual(['cleanse', 'spf']);
    expect(copy.slots.map((s) => s.uid)).not.toEqual(am.slots.map((s) => s.uid));
    expect(out[0]).toBe(am);
  });

  it('leaves the list alone for a bad index', () => {
    const list = [session('am', 'AM')];
    expect(duplicateSession(list, 3, newUid)).toBe(list);
  });
});

describe('copySessionToDays', () => {
  it('appends a copy to each target day, keeping the key unless taken there', () => {
    const days = emptyDays();
    const am = session('am', 'AM');
    days.mon = [am];
    days.wed = [session('am', 'AM old')];
    const out = copySessionToDays(days, am, ['tue', 'wed'], newUid);
    expect(out.mon).toEqual([am]);
    expect(out.tue.map((s) => [s.key, s.name])).toEqual([['am', 'AM']]);
    expect(out.wed.map((s) => [s.key, s.name])).toEqual([
      ['am', 'AM old'],
      ['', 'AM'],
    ]);
    expect(out.tue[0]!.uid).not.toBe(am.uid);
    expect(days.tue).toEqual([]);
  });
});

describe('copyDayToDays', () => {
  it('replaces each target day with copies of the source day', () => {
    const days = emptyDays();
    days.mon = [session('am', 'AM'), session('pm', 'PM')];
    days.tue = [session('x', 'Old')];
    const out = copyDayToDays(days, 'mon', ['mon', 'tue', 'sun'] as Weekday[], newUid);
    expect(out.mon).toBe(days.mon);
    for (const d of ['tue', 'sun'] as const) {
      expect(out[d].map((s) => [s.key, s.name])).toEqual([
        ['am', 'AM'],
        ['pm', 'PM'],
      ]);
    }
    expect(out.tue[0]!.uid).not.toBe(out.sun[0]!.uid);
    expect(out.wed).toEqual([]);
  });

  it('names the target days that would lose sessions', () => {
    const days = emptyDays();
    days.tue = [session('x', 'X')];
    days.fri = [session('y', 'Y')];
    expect(daysWithSessions(days, ['fri', 'tue', 'wed'])).toEqual(['tue', 'fri']);
  });
});

describe('suggestTags', () => {
  const known = [
    { tag: 'serum', count: 4 },
    { tag: 'cleanser', count: 9 },
    { tag: 'retinoid', count: 2 },
    { tag: 'gel-cleanser', count: 1 },
    { tag: 'spf', count: 4 },
  ];

  it('lists unchosen tags, most used first, then A–Z', () => {
    const { shown, total } = suggestTags(known, ['spf'], '', 10);
    expect(shown.map((k) => k.tag)).toEqual(['cleanser', 'serum', 'retinoid', 'gel-cleanser']);
    expect(total).toBe(4);
  });

  it('filters by the typed text, prefix matches first', () => {
    const { shown } = suggestTags(known, [], ' Cle', 10);
    expect(shown.map((k) => k.tag)).toEqual(['cleanser', 'gel-cleanser']);
  });

  it('caps the list but reports the total', () => {
    const { shown, total } = suggestTags(known, [], '', 2);
    expect(shown).toHaveLength(2);
    expect(total).toBe(5);
  });
});

describe('parseDoseSteps (DECISIONS.md #98)', () => {
  it('reads "week: dose" lines and marks lines without a week', () => {
    expect(parseDoseSteps('5: 500 mg\nweek 9 = 250 mg\n\n')).toEqual([
      { from_week: 5, dose: '500 mg' },
      { from_week: 9, dose: '250 mg' },
    ]);
    expect(parseDoseSteps('more later')).toEqual([{ from_week: 0, dose: 'more later' }]);
  });
});
