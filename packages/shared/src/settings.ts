import { z } from 'zod';
import { DEFAULT_PURPOSE_TAGS } from './block.js';
import { PHOTO_MAX_EDGE } from './journal.js';
import { DEFAULT_SWAP_PROMPTS, SWAP_PROMPT_MODES } from './timerules.js';

// Settings (SPEC §6). Reminders and push notifications were removed (DECISIONS.md #96).

const swapPrompt = z.strictObject({
  mode: z.enum(SWAP_PROMPT_MODES),
  threshold: z.number().int().min(1).max(50),
});

export const userSettingsSchema = z.strictObject({
  day_end_hour: z.number().int().min(0).max(6),
  /** Days before a block's end date that Today shows the "ends soon" banner. */
  block_end_reminder_days: z.number().int().min(1).max(60),
  swap_prompts: z.strictObject({ skincare: swapPrompt }),
  purpose_tags: z
    .array(z.string().trim().min(1, 'Tag is empty').max(40))
    .max(50)
    .refine((t) => new Set(t.map((x) => x.toLowerCase())).size === t.length, 'Tags repeat'),
  /** Longest photo edge in pixels, on the phone and on the server. */
  photo_max_edge: z.number().int().min(640).max(4096),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;
export type SettingKey = keyof UserSettings;
export const SETTING_KEYS = Object.keys(userSettingsSchema.shape) as SettingKey[];

export const DEFAULT_SETTINGS: UserSettings = {
  day_end_hour: 3,
  block_end_reminder_days: 7,
  swap_prompts: DEFAULT_SWAP_PROMPTS,
  purpose_tags: [...DEFAULT_PURPOSE_TAGS],
  photo_max_edge: PHOTO_MAX_EDGE,
};

/** A partial update: only the keys sent change. */
export const settingsPatchSchema = userSettingsSchema.partial();
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const settingsResponseSchema = z.object({ settings: userSettingsSchema });
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;
