import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'danger' | 'link';

const VARIANTS: Record<Variant, string> = {
  primary:
    'min-h-12 w-full rounded-xl bg-sky-600 px-4 font-semibold text-white active:bg-sky-700 disabled:opacity-50',
  secondary:
    'min-h-12 w-full rounded-xl bg-slate-200 px-4 font-medium text-slate-900 active:bg-slate-300 disabled:opacity-50 dark:bg-slate-700 dark:text-slate-100 dark:active:bg-slate-600',
  danger:
    'min-h-10 rounded-lg px-3 text-sm font-medium text-red-600 active:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:active:bg-red-950',
  link: 'min-h-10 px-1 text-sm font-medium text-sky-600 disabled:opacity-50 dark:text-sky-400',
};

export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type={type} className={`${VARIANTS[variant]} ${className}`} {...props} />;
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl bg-white p-5 shadow-sm dark:bg-slate-800 ${className}`}>
      {children}
    </div>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
      {children}
    </p>
  );
}

/** Full-screen frame for the signed-out screens (no tab bar). */
export function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="pt-safe pb-safe mx-auto flex h-full max-w-md flex-col justify-center overflow-y-auto px-5 py-8">
      <h1 className="text-center text-3xl font-semibold">{title}</h1>
      <div className="mt-8">{children}</div>
    </main>
  );
}

export const inputClass =
  'mt-1 block min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100';

/** "23 Nov 2026, 14:30" in the device's time zone. */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
