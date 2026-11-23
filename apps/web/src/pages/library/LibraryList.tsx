import { LIBRARY_KINDS, type LibraryKind } from '@replan/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { inputClass } from '../../components/ui';
import { KIND_LABELS, LIBRARY_KEY, libraryTags, listLibrary } from '../../lib/library';

const PAGE = 200;

/** More → Library (SPEC §6): search, filter by kind and tag, show archived. */
export function LibraryList() {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<LibraryKind | undefined>(undefined);
  const [tags, setTags] = useState<string[]>([]);
  const [archived, setArchived] = useState(false);

  const list = useQuery({
    queryKey: [...LIBRARY_KEY, 'list', { q, kind, tags, archived }],
    queryFn: () =>
      listLibrary({
        q: q.trim() || undefined,
        kind,
        tags: tags.join(',') || undefined,
        archived: archived ? 'only' : 'exclude',
        limit: PAGE,
      }),
    placeholderData: keepPreviousData,
  });
  const tagList = useQuery({
    queryKey: [...LIBRARY_KEY, 'tags', kind],
    queryFn: () => libraryTags(kind),
  });

  const toggleTag = (t: string) =>
    setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  const chip = (active: boolean) =>
    `shrink-0 rounded-full px-3 py-1.5 text-sm ${
      active
        ? 'bg-sky-600 text-white'
        : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
    }`;
  const shownTags = [
    ...tags,
    ...(tagList.data ?? [])
      .map((t) => t.tag)
      .filter((t) => !tags.includes(t))
      .slice(0, 24),
  ];

  return (
    <section className="py-6">
      <Link to="/more" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ More
      </Link>
      <div className="mt-1 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Library</h1>
        <Link
          to={`/more/library/new${kind ? `?kind=${kind}` : ''}`}
          className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white"
        >
          + New
        </Link>
      </div>

      <input
        type="search"
        aria-label="Search library"
        placeholder="Search names and aliases"
        className={`${inputClass} mt-4`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />

      <div role="group" aria-label="Kind" className="mt-3 flex gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          aria-pressed={kind === undefined}
          className={chip(kind === undefined)}
          onClick={() => {
            setKind(undefined);
            setTags([]);
          }}
        >
          All
        </button>
        {LIBRARY_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            className={chip(kind === k)}
            onClick={() => {
              setKind(k);
              setTags([]);
            }}
          >
            {KIND_LABELS[k].many}
          </button>
        ))}
      </div>

      {shownTags.length > 0 && (
        <div role="group" aria-label="Tags" className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {shownTags.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tags.includes(t)}
              className={chip(tags.includes(t))}
              onClick={() => toggleTag(t)}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      <label className="mt-3 flex min-h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="h-5 w-5"
          checked={archived}
          onChange={(e) => setArchived(e.target.checked)}
        />
        Show archived only
      </label>

      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400" data-testid="library-count">
        {list.data
          ? list.data.total > list.data.items.length
            ? `Showing ${list.data.items.length} of ${list.data.total}. Search to narrow.`
            : `${list.data.total} ${list.data.total === 1 ? 'item' : 'items'}`
          : 'Loading…'}
      </p>

      <ul
        aria-label="Library items"
        className="mt-2 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white shadow-sm dark:divide-slate-700 dark:bg-slate-800"
      >
        {list.data?.items.map((item) => (
          <li key={item.id}>
            <Link to={`/more/library/${item.id}`} className="block min-h-12 px-4 py-2.5">
              <span className="font-medium">{item.name}</span>
              <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">
                {KIND_LABELS[item.kind].one}
                {item.tags.length > 0 ? ` · ${item.tags.join(', ')}` : ''}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {list.data?.total === 0 && (
        <p className="mt-4 text-center text-sm text-slate-500 dark:text-slate-400">
          Nothing matches. Try another search or add a new item.
        </p>
      )}
    </section>
  );
}
