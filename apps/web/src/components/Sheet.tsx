import { useEffect, type ReactNode } from 'react';

/** Bottom sheet over the current screen. Closes on the backdrop or Escape. */
export function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="pb-safe relative max-h-[92%] w-full max-w-md overflow-y-auto rounded-t-3xl bg-slate-50 px-4 pt-4 shadow-xl dark:bg-slate-900"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            type="button"
            className="min-h-10 px-2 text-sm font-medium text-sky-600 dark:text-sky-400"
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
        <div className="mt-3 pb-6">{children}</div>
      </div>
    </div>
  );
}
