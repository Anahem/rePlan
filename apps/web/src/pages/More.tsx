import { Link } from 'react-router';

const LINKS = [
  { label: 'Library', to: '/more/library' },
  { label: 'Metrics', to: '/more/metrics' },
  { label: 'Import', to: '/more/import' },
  { label: 'Sign-in & devices', to: '/more/devices' },
];

const LATER = [
  { label: 'Export', milestone: 'M8' },
  { label: 'Settings', milestone: 'M9' },
];

/** More tab (SPEC §6). Library, Metrics, Import and Sign-in & devices exist so far. */
export function More() {
  return (
    <section className="py-6">
      <h1 className="text-2xl font-semibold">More</h1>
      <ul className="mt-6 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white shadow-sm dark:divide-slate-700 dark:bg-slate-800">
        {LINKS.map((item) => (
          <li key={item.to}>
            <Link
              to={item.to}
              className="flex min-h-12 items-center justify-between px-4 font-medium"
            >
              {item.label}
              <span aria-hidden="true" className="text-slate-400">
                ›
              </span>
            </Link>
          </li>
        ))}
        {LATER.map((item) => (
          <li key={item.label} className="flex min-h-12 items-center justify-between px-4">
            <span className="text-slate-400 dark:text-slate-500">{item.label}</span>
            <span className="text-xs text-slate-400 dark:text-slate-500">{item.milestone}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
