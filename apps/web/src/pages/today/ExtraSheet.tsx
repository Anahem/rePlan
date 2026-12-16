import {
  ITEM_KIND_FOR_BLOCK,
  type BlockKind,
  type LibraryItem,
  type TodayItem,
} from '@replan/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { LIBRARY_KEY, listLibrary } from '../../lib/library';
import { saveLog } from '../../lib/today';

const NAME_SUGGESTIONS: Record<BlockKind, string[]> = {
  skincare: ['Mask', 'Spot treatment', 'Sunscreen top-up'],
  supplements: ['Extra dose', 'Electrolytes'],
  cycle: ['Extra dose'],
};

const toTodayItem = (i: LibraryItem): TodayItem => ({
  id: i.id,
  name: i.name,
  kind: i.kind,
  tags: i.tags,
  archived: i.archivedAt !== null,
});

/** "+ Extra session" (SPEC §5.4): logged beside the plan, never replacing a slot. */
export function ExtraSheet({
  kind,
  blockId,
  date,
  onClose,
}: {
  kind: BlockKind;
  blockId: string;
  date: string;
  onClose: () => void;
}) {
  const [name, setName] = useState(NAME_SUGGESTIONS[kind][0]!);
  const [q, setQ] = useState('');
  const [item, setItem] = useState<TodayItem | null>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const itemKind = ITEM_KIND_FOR_BLOCK[kind];
  const search = useQuery({
    queryKey: [...LIBRARY_KEY, 'list', { kind: itemKind, q, extra: true }],
    queryFn: () => listLibrary({ kind: itemKind, q: q.trim() || undefined, limit: 30 }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const save = async () => {
    setError('');
    if (!name.trim()) return setError('Name the session.');
    const payload = { notes: notes.trim() || null };
    await saveLog(
      {
        blockId,
        date,
        sessionKey: 'extra',
        slotKey: null,
        plannedItemId: null,
        extraSessionName: name.trim(),
      },
      {
        status: 'done',
        actualItemId: item?.id ?? null,
        payload,
      },
    );
    onClose();
  };

  return (
    <Sheet title="Extra session" onClose={onClose}>
      <div className="space-y-4">
        <label className="block text-sm font-medium">
          Session name
          <input
            className={inputClass}
            list="extra-names"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <datalist id="extra-names">
            {NAME_SUGGESTIONS[kind].map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </label>
        <div className="text-sm font-medium">
          Item (optional)
          {item ? (
            <p className="mt-1 flex items-center justify-between">
              {item.name}
              <button
                type="button"
                className="text-sm text-sky-600 dark:text-sky-400"
                onClick={() => setItem(null)}
              >
                Change
              </button>
            </p>
          ) : (
            <>
              <input
                type="search"
                aria-label="Search the library"
                placeholder="Search"
                className={inputClass}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <ul className="mt-1 max-h-48 divide-y divide-slate-200 overflow-y-auto rounded-xl bg-white dark:divide-slate-700 dark:bg-slate-800">
                {search.data?.items.map((i) => (
                  <li key={i.id}>
                    <button
                      type="button"
                      className="block min-h-10 w-full px-3 text-left font-normal"
                      onClick={() => setItem(toTodayItem(i))}
                    >
                      {i.name}
                    </button>
                  </li>
                ))}
              </ul>
              {search.isError && (
                <p className="mt-1 text-xs text-slate-500">The library needs a connection.</p>
              )}
            </>
          )}
        </div>
        <label className="block text-sm font-medium">
          Notes
          <textarea
            rows={2}
            className={`${inputClass} py-2`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
        <ErrorText>{error}</ErrorText>
        <Button onClick={() => void save()}>Save</Button>
      </div>
    </Sheet>
  );
}
