import type { Prefill, SwapOption, TodayItem } from '@replan/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Sheet } from '../../components/Sheet';
import { errorText } from '../../lib/blocks';
import { fetchSwaps, type LogTarget } from '../../lib/today';

/** Swap picker (SPEC §5.8): alternatives with equipment chips and Show all. */
export function SwapSheet({
  title,
  target,
  onPick,
  onClose,
}: {
  title: string;
  target: LogTarget & { slotKey: string };
  onPick: (option: SwapOption, item: TodayItem, prefill: Prefill | undefined) => void;
  onClose: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const [equipment, setEquipment] = useState<string | null>(null);
  const swaps = useQuery({
    queryKey: ['swaps', target.blockId, target.date, target.sessionKey, target.slotKey, showAll],
    queryFn: () =>
      fetchSwaps({
        blockId: target.blockId,
        date: target.date,
        sessionKey: target.sessionKey,
        slotKey: target.slotKey,
        showAll,
      }),
    retry: false,
  });
  const options = (swaps.data?.options ?? []).filter(
    (o) => equipment === null || o.equipment === equipment,
  );
  const chip = (on: boolean) =>
    `shrink-0 rounded-full px-3 py-1.5 text-sm ${
      on
        ? 'bg-sky-600 text-white'
        : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
    }`;

  return (
    <Sheet title={title} onClose={onClose}>
      {swaps.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {swaps.isError && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {navigator.onLine ? errorText(swaps.error) : 'Swaps need a connection.'}
        </p>
      )}
      {swaps.data && (
        <>
          {swaps.data.equipment.length > 0 && (
            <div role="group" aria-label="Equipment" className="flex gap-2 overflow-x-auto pb-2">
              <button
                type="button"
                aria-pressed={equipment === null}
                className={chip(equipment === null)}
                onClick={() => setEquipment(null)}
              >
                Any
              </button>
              {swaps.data.equipment.map((e) => (
                <button
                  key={e}
                  type="button"
                  aria-pressed={equipment === e}
                  className={chip(equipment === e)}
                  onClick={() => setEquipment(e)}
                >
                  {e}
                </button>
              ))}
            </div>
          )}
          <ul
            aria-label="Alternatives"
            className="divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white shadow-sm dark:divide-slate-700 dark:bg-slate-800"
          >
            {options.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  className="block min-h-12 w-full px-4 py-2.5 text-left"
                  onClick={() => onPick(o, swaps.data.items[o.id]!, swaps.data.prefill[o.id])}
                >
                  <span className="font-medium">{o.name}</span>
                  <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">
                    {[o.lastUsed ? 'used here before' : null, o.equipment, o.tags.join(', ')]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {options.length === 0 && (
            <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
              Nothing in the library fits this slot’s tags.
            </p>
          )}
          {!showAll && (
            <button
              type="button"
              className="mt-3 min-h-10 text-sm font-medium text-sky-600 dark:text-sky-400"
              onClick={() => setShowAll(true)}
            >
              Show all
            </button>
          )}
        </>
      )}
    </Sheet>
  );
}
