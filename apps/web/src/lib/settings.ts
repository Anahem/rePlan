import {
  DEFAULT_SETTINGS,
  settingsResponseSchema,
  type SettingsPatch,
  type SettingsResponse,
} from '@replan/shared';
import { api } from './api';

export const SETTINGS_KEY = ['settings'] as const;

// Values other screens need offline (photo size, purpose tags) are kept here too.
const CACHE = 'replan.settings';

function remember(s: SettingsResponse) {
  try {
    localStorage.setItem(
      CACHE,
      JSON.stringify({
        photo_max_edge: s.settings.photo_max_edge,
        purpose_tags: s.settings.purpose_tags,
      }),
    );
  } catch {
    // Private mode or storage full: the defaults are used.
  }
}

function cached(): { photo_max_edge?: number; purpose_tags?: string[] } {
  try {
    return JSON.parse(localStorage.getItem(CACHE) ?? '{}') as ReturnType<typeof cached>;
  } catch {
    return {};
  }
}

export const photoMaxEdge = () => cached().photo_max_edge ?? DEFAULT_SETTINGS.photo_max_edge;
export const purposeTags = () => cached().purpose_tags ?? DEFAULT_SETTINGS.purpose_tags;

export async function fetchSettings(): Promise<SettingsResponse> {
  const s = settingsResponseSchema.parse(await api('/api/settings'));
  remember(s);
  return s;
}

export async function saveSettings(patch: SettingsPatch): Promise<SettingsResponse> {
  const s = settingsResponseSchema.parse(
    await api('/api/settings', { method: 'PATCH', body: patch }),
  );
  remember(s);
  return s;
}
