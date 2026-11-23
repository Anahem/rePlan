/** Display name used by the PWA manifest, page title and server logs. */
export const APP_NAME = 'rePlan';

/** Bottom tab bar order (SPEC §6). */
export const TABS = [
  { path: '/', label: 'Today' },
  { path: '/timeline', label: 'Timeline' },
  { path: '/blocks', label: 'Blocks' },
  { path: '/analysis', label: 'Analysis' },
  { path: '/more', label: 'More' },
] as const;

export type Tab = (typeof TABS)[number];
