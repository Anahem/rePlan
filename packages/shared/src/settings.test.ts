import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, settingsPatchSchema, userSettingsSchema } from './settings.js';

describe('settings schema', () => {
  it('accepts the defaults', () => {
    expect(userSettingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  });

  it('refuses out-of-range values and unknown keys', () => {
    expect(settingsPatchSchema.safeParse({ day_end_hour: 7 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ block_end_reminder_days: 7 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ photo_max_edge: 100 }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ colour: 'blue' }).success).toBe(false);
    // Reminders were removed (DECISIONS.md #96).
    expect(settingsPatchSchema.safeParse({ notifications: { metrics: true } }).success).toBe(false);
  });

  it('refuses repeated purpose tags, ignoring case', () => {
    expect(settingsPatchSchema.safeParse({ purpose_tags: ['cut', 'Cut'] }).success).toBe(false);
    expect(settingsPatchSchema.safeParse({ purpose_tags: ['cut', 'bulk'] }).success).toBe(true);
  });
});
