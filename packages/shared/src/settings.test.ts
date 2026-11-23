import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  isDue,
  isMetricDue,
  sessionMatches,
  settingsPatchSchema,
  userSettingsSchema,
  wallClock,
} from './settings.js';

describe('settings schema', () => {
  it('accepts the defaults', () => {
    expect(userSettingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it('refuses out-of-range values and unknown keys', () => {
    expect(settingsPatchSchema.safeParse({ day_end_hour: 7 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ block_end_reminder_days: 0 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ photo_max_edge: 100 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ colour: 'blue' }).success).toBe(false);
    expect(
      settingsPatchSchema.safeParse({
        notifications: { ...DEFAULT_SETTINGS.notifications, workout: '25:00' },
      }).success,
    ).toBe(false);
  });

  it('refuses repeated purpose tags, ignoring case', () => {
    expect(settingsPatchSchema.safeParse({ purpose_tags: ['cut', 'Cut'] }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ purpose_tags: ['cut', 'bulk'] }).success).toBe(true);
  });
});

describe('wallClock', () => {
  it('gives the local date, time and weekday without the day-end shift', () => {
    // 2026-11-23 01:30 in London is a Monday.
    expect(wallClock(new Date('2026-11-23T01:30:00Z'), 'Europe/London')).toEqual({
      date: '2026-11-23',
      time: '01:30',
      weekday: 'mon',
    });
    expect(wallClock(new Date('2026-11-23T20:00:00Z'), 'Asia/Kolkata')).toEqual({
      date: '2026-11-24',
      time: '01:30',
      weekday: 'tue',
    });
  });
});

describe('isDue', () => {
  const now = { date: '2026-11-23', time: '07:45' };
  it('fires at or after its time within the window, once per date', () => {
    expect(isDue('07:30', now, undefined)).toBe(true);
    expect(isDue('07:45', now, undefined)).toBe(true);
    expect(isDue('07:50', now, undefined)).toBe(false);
    expect(isDue('07:30', now, '2026-11-23')).toBe(false);
    expect(isDue('07:30', now, '2026-11-22')).toBe(true);
  });
  it('does not fire long after its time', () => {
    expect(isDue('05:30', now, undefined)).toBe(false);
  });
});

describe('isMetricDue', () => {
  const now = { date: '2026-11-23', time: '08:05', weekday: 'mon' as const };
  it('handles daily, weekly and none', () => {
    expect(isMetricDue({ type: 'daily', time: '08:00' }, now, undefined)).toBe(true);
    expect(isMetricDue({ type: 'weekly', weekday: 'mon', time: '08:00' }, now, undefined)).toBe(
      true,
    );
    expect(isMetricDue({ type: 'weekly', weekday: 'tue', time: '08:00' }, now, undefined)).toBe(
      false,
    );
    expect(isMetricDue({ type: 'none' }, now, undefined)).toBe(false);
  });
});

describe('sessionMatches', () => {
  it('matches AM and PM sessions by name or key', () => {
    expect(sessionMatches('am', { key: 'am', name: 'AM' })).toBe(true);
    expect(sessionMatches('am', { key: 'morning-routine', name: 'Routine' })).toBe(true);
    expect(sessionMatches('pm', { key: 'am', name: 'AM' })).toBe(false);
    expect(sessionMatches('pm', { key: 'night', name: 'Night' })).toBe(true);
    expect(sessionMatches('am', { key: 'cleanse', name: 'Camera' })).toBe(false);
  });
});
