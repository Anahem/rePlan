import { TABS } from '@replan/shared';
import { useEffect } from 'react';
import { NavLink, Outlet } from 'react-router';
import { startUploads } from './lib/journal';
import { startSync } from './lib/offline';
import { fetchSettings } from './lib/settings';
import { useOnline } from './lib/useOnline';

export function Layout() {
  const online = useOnline();
  // Sends queued writes now, when the device comes online, and every 30 s (SPEC §5.11).
  useEffect(() => startSync(), []);
  // Keeps the photo size and purpose tags at hand for offline use.
  useEffect(() => {
    fetchSettings().catch(() => undefined);
  }, []);
  // Photos upload in the background with backoff (SPEC §8 step 3).
  useEffect(() => startUploads(), []);
  return (
    <div className="flex h-full flex-col">
      <main className="pt-safe flex-1 overflow-y-auto px-4 pb-4">
        {!online && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/40 dark:text-amber-100"
          >
            Offline
          </p>
        )}
        <Outlet />
      </main>
      <nav
        aria-label="Main"
        className="pb-safe border-t border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90"
      >
        <ul className="grid grid-cols-5">
          {TABS.map((tab) => (
            <li key={tab.path}>
              <NavLink
                to={tab.path}
                end={tab.path === '/'}
                className={({ isActive }) =>
                  `flex min-h-12 items-center justify-center py-3 text-xs font-medium ${
                    isActive
                      ? 'text-sky-600 dark:text-sky-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`
                }
              >
                {tab.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
