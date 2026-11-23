import { Link } from 'react-router';

const LATER = [
  { label: 'Library', milestone: 'M2' },
  { label: 'Metrics', milestone: 'M6' },
  { label: 'Import', milestone: 'M3' },
  { label: 'Export', milestone: 'M8' },
  { label: 'Settings', milestone: 'M9' },
];

/** More tab (SPEC §6). Only Sign-in & devices exists so far. */
export function More() {
  return (
    <section className="py-6">
      <h1 className="text-2xl font-semibold">More</h1>
      <ul className="mt-6 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white shadow-sm dark:divide-slate-700 dark:bg-slate-800">
        {LATER.map((item) => (
          <li key={item.label} className="flex min-h-12 items-center justify-between px-4">
            <span className="text-slate-400 dark:text-slate-500">{item.label}</span>
            <span className="text-xs text-slate-400 dark:text-slate-500">{item.milestone}</span>
          </li>
        ))}
        <li>
          <Link
            to="/more/devices"
            className="flex min-h-12 items-center justify-between px-4 font-medium"
          >
            Sign-in &amp; devices
            <span aria-hidden="true" className="text-slate-400">
              ›
            </span>
          </Link>
        </li>
      </ul>
    </section>
  );
}
