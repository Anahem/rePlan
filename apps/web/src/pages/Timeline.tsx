import {
  BLOCK_KINDS,
  photoUrl,
  thumbUrl,
  type BlockKind,
  type Photo,
  type Post,
  type TimelineItem,
} from '@replan/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button, Card, ErrorText, inputClass } from '../components/ui';
import { BLOCKS_KEY, BLOCK_KIND_LABELS, errorText, formatDate, listBlocks } from '../lib/blocks';
import {
  TIMELINE_KEY,
  archivePhoto,
  editPostText,
  fetchTimeline,
  onUploaded,
  useUploads,
  type TimelineFilters,
} from '../lib/journal';
import { onSynced, useOutbox } from '../lib/offline';
import type { UploadEntry } from '../lib/offline';

const STATUS_WORD: Record<string, string> = {
  done: 'Done',
  swapped: 'Swapped',
  skipped_intentional: 'Skipped',
  late_logged: 'Logged late',
};

function PhotoTile({ photo, local }: { photo: Photo; local: UploadEntry | undefined }) {
  const blobUrl = useMemo(() => (local ? URL.createObjectURL(local.blob) : null), [local]);
  useEffect(() => () => void (blobUrl && URL.revokeObjectURL(blobUrl)), [blobUrl]);
  const uploaded = photo.uploadStatus === 'uploaded';
  const src = uploaded ? thumbUrl(photo.id) : blobUrl;
  const img = src ? (
    <img src={src} alt="Journal photo" className="aspect-square w-full rounded-lg object-cover" />
  ) : (
    <div className="aspect-square w-full rounded-lg bg-slate-200 dark:bg-slate-700" />
  );
  return (
    <div className="relative">
      {uploaded ? (
        <a href={photoUrl(photo.id)} target="_blank" rel="noreferrer">
          {img}
        </a>
      ) : (
        img
      )}
      {!uploaded && (
        <span
          data-testid="upload-pending"
          className="absolute bottom-1 left-1 rounded-full bg-amber-500 px-2 py-0.5 text-xs font-medium text-white"
        >
          {local?.error ? 'Upload failed' : 'Uploading'}
        </span>
      )}
    </div>
  );
}

function PostCard({ post, pending }: { post: Post; pending: boolean }) {
  const qc = useQueryClient();
  const uploads = useUploads();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(post.text ?? '');
  const [error, setError] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: TIMELINE_KEY });
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <div>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Journal · {post.blockName}
        {pending ? ' · not synced' : ''}
      </p>
      {editing ? (
        <div className="mt-1 space-y-2">
          <textarea
            aria-label="Post text"
            className={`${inputClass} py-2`}
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="grid grid-cols-2 gap-2">
            <Button
              onClick={() =>
                void run(async () => {
                  await editPostText(post.id, text.trim() || null);
                  setEditing(false);
                })
              }
            >
              Save
            </Button>
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        post.text && <p className="mt-0.5 whitespace-pre-wrap">{post.text}</p>
      )}
      {post.photos.length > 0 && (
        <ul aria-label="Photos" className="mt-2 grid grid-cols-3 gap-2">
          {post.photos.map((p) => (
            <li key={p.id}>
              <PhotoTile photo={p} local={uploads.find((u) => u.id === p.id)} />
              {editing && (
                <Button
                  variant="danger"
                  onClick={() => {
                    if (window.confirm('Archive this photo? It is kept but hidden.')) {
                      void run(() => archivePhoto(p.id));
                    }
                  }}
                >
                  Archive
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!pending && !editing && (
        <Button variant="link" onClick={() => setEditing(true)}>
          Edit
        </Button>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

function ItemRow({ item }: { item: TimelineItem }) {
  if (item.type === 'post') return <PostCard post={item.post} pending={false} />;
  if (item.type === 'metric') {
    return (
      <p>
        <span className="text-xs text-slate-500 dark:text-slate-400">Metric · </span>
        <Link to={`/more/metrics/${item.metricId}`} className="font-medium">
          {item.metricName}
        </Link>{' '}
        {item.value}
        {item.note ? <span className="text-slate-500"> · {item.note}</span> : null}
      </p>
    );
  }
  if (item.type === 'event') {
    return <p className="text-sm text-slate-500 italic dark:text-slate-400">{item.text}</p>;
  }
  const swapped = item.log.actualItemId && item.log.actualItemId !== item.log.plannedItemId;
  return (
    <p>
      <span className="text-xs text-slate-500 dark:text-slate-400">
        {BLOCK_KIND_LABELS[item.kind]} · {item.sessionName}
        {item.slotLabel ? ` · ${item.slotLabel}` : ''} ·{' '}
      </span>
      <span className="font-medium">{item.itemName ?? item.slotLabel ?? item.sessionName}</span>
      {swapped && item.plannedName ? (
        <span className="text-xs text-slate-500 line-through"> {item.plannedName}</span>
      ) : null}
      <span className="text-sm text-slate-500 dark:text-slate-400">
        {' '}
        · {STATUS_WORD[item.log.status] ?? item.log.status}
      </span>
    </p>
  );
}

/** Timeline (SPEC §6): logs, posts, metrics and block changes, newest first. */
export function Timeline() {
  const qc = useQueryClient();
  const outbox = useOutbox();
  const [filters, setFilters] = useState<TimelineFilters>({});
  const blocks = useQuery({ queryKey: [...BLOCKS_KEY, 'list'], queryFn: listBlocks });
  const feed = useInfiniteQuery({
    queryKey: [...TIMELINE_KEY, filters],
    queryFn: ({ pageParam }) => fetchTimeline(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  useEffect(() => {
    const refresh = () => void qc.invalidateQueries({ queryKey: TIMELINE_KEY });
    const a = onSynced(refresh);
    const b = onUploaded(refresh);
    return () => {
      a();
      b();
    };
  }, [qc]);

  // Posts still in the outbox show at once.
  const local = outbox.flatMap((e) =>
    e.kind === 'post' &&
    !e.error &&
    (!filters.kind || e.preview.kind === filters.kind) &&
    (!filters.blockId || e.preview.blockId === filters.blockId) &&
    (filters.only !== 'photos' || e.preview.photos.length > 0)
      ? [e.preview]
      : [],
  );
  const days = feed.data?.pages.flatMap((p) => p.days) ?? [];

  return (
    <section className="py-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Timeline</h1>
        <Link
          to="/journal/new"
          className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white"
        >
          + Post
        </Link>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
        <select
          aria-label="Kind"
          className={`${inputClass} mt-0`}
          value={filters.kind ?? ''}
          onChange={(e) =>
            setFilters((f) => ({
              ...f,
              kind: (e.target.value || undefined) as BlockKind | undefined,
            }))
          }
        >
          <option value="">All kinds</option>
          {BLOCK_KINDS.map((k) => (
            <option key={k} value={k}>
              {BLOCK_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <select
          aria-label="Block"
          className={`${inputClass} mt-0`}
          value={filters.blockId ?? ''}
          onChange={(e) => setFilters((f) => ({ ...f, blockId: e.target.value || undefined }))}
        >
          <option value="">All blocks</option>
          {(blocks.data ?? [])
            .filter((b) => b.startDate && (!filters.kind || b.kind === filters.kind))
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
        </select>
        <select
          aria-label="Show"
          className={`${inputClass} mt-0`}
          value={filters.only ?? ''}
          onChange={(e) =>
            setFilters((f) => ({
              ...f,
              only: (e.target.value || undefined) as TimelineFilters['only'],
            }))
          }
        >
          <option value="">Everything</option>
          <option value="posts">Posts only</option>
          <option value="photos">Photos only</option>
        </select>
      </div>

      {local.length > 0 && (
        <Card className="mt-4 space-y-3">
          {local.map((p) => (
            <PostCard key={p.id} post={p} pending />
          ))}
        </Card>
      )}
      {feed.isPending && <p className="mt-6 text-sm text-slate-500">Loading…</p>}
      {feed.isError && (
        <p role="alert" className="mt-6 text-sm text-red-600 dark:text-red-400">
          {errorText(feed.error)}
        </p>
      )}
      {feed.data && days.length === 0 && local.length === 0 && (
        <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">Nothing here yet.</p>
      )}
      <div className="mt-4 space-y-4">
        {days.map((d) => (
          <section key={d.date} aria-label={d.date}>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="font-semibold">{formatDate(d.date)}</h2>
              <Link to={`/?date=${d.date}`} className="text-sm text-sky-600 dark:text-sky-400">
                Plan vs actual
              </Link>
            </div>
            <Card className="mt-1 space-y-3 p-4">
              {d.items.map((it, i) => (
                <ItemRow key={`${it.type}-${i}-${it.at}`} item={it} />
              ))}
            </Card>
          </section>
        ))}
      </div>
      {feed.hasNextPage && (
        <Button
          variant="secondary"
          className="mt-4"
          disabled={feed.isFetchingNextPage}
          onClick={() => void feed.fetchNextPage()}
        >
          {feed.isFetchingNextPage ? 'Loading…' : 'Older'}
        </Button>
      )}
    </section>
  );
}
