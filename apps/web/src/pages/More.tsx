import { Link } from 'react-router';

const LINKS = [
  { label: 'Library', to: '/more/library' },
  { label: 'Metrics', to: '/more/metrics' },
  { label: 'Import', to: '/more/import' },
  { label: 'Export', to: '/more/export' },
  { label: 'Settings', to: '/more/settings' },
  { label: 'Sign-in & devices', to: '/more/devices' },
];

/** More tab (SPEC §6). */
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
      </ul>
    </section>
  );
}
