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

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------

export type PushState = 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on';

const standalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

/** Whether this browser can get notifications, and whether it does. */
export async function pushState(): Promise<PushState> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    // iPhone Safari only offers push to a home-screen app (iOS 16.4+).
    return isIos() && !standalone() ? 'needs-install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Asks for permission (from a tap, as iOS requires) and registers this device. */
export async function enablePush(publicKey: string): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = keyBytes(publicKey);
  if (sub) {
    // A subscription made with another server key can't be used: start again.
    const old = sub.options.applicationServerKey;
    const same =
      old &&
      new Uint8Array(old).length === key.length &&
      new Uint8Array(old).every((b, i) => b === key[i]);
    if (!same) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/api/push/subscriptions', { body: sub.toJSON() });
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api('/api/push/subscriptions', { method: 'DELETE', body: { endpoint: sub.endpoint } });
    await sub.unsubscribe();
  }
  return 'off';
}

export async function sendTestPush(): Promise<{ sent: number; failed: number }> {
  return api('/api/push/test', { method: 'POST', body: {} });
}
