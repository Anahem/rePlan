import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { DefinitionView } from '../../components/DefinitionView';
import { Button, Card, ErrorText, formatDateTime, inputClass } from '../../components/ui';
import {
  BLOCKS_KEY,
  BLOCK_KIND_LABELS,
  REASON_LABELS,
  activateBlock,
  archiveBlock,
  deviceToday,
  downloadExport,
  errorText,
  formatDate,
  getBlock,
  listBlocks,
  pauseBlock,
  queueBlock,
  resumeBlock,
  rerunBlock,
  unqueueBlock,
} from '../../lib/blocks';
import { blockDates, groupOf } from './BlocksList';
import { PauseForm } from './PauseForm';

const STATUS_TEXT = { active: 'Active', queued: 'Queued', draft: 'Draft', archived: 'Archived' };

/** Block detail (SPEC §6): definition by day, revisions, and the lifecycle actions. */
export function BlockDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [version, setVersion] = useState<number | undefined>(undefined);
  const [startDate, setStartDate] = useState(deviceToday());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pausing, setPausing] = useState(false);

  const block = useQuery({
    queryKey: [...BLOCKS_KEY, 'detail', id, version ?? 'latest'],
    queryFn: () => getBlock(id, version),
  });
  const all = useQuery({ queryKey: [...BLOCKS_KEY, 'list'], queryFn: listBlocks });

  const act = useMutation({
    mutationFn: async (fn: () => Promise<{ id: string }>) => fn(),
    onMutate: () => {
      setError('');
      setNotice('');
    },
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: BLOCKS_KEY });
      if (result.id !== id) navigate(`/blocks/${result.id}`);
    },
    onError: (err) => setError(errorText(err)),
  });

  if (block.isPending) return <p className="py-6 text-sm text-slate-500">Loading…</p>;
  if (block.isError) {
    return (
      <section className="py-6">
        <Link to="/blocks" className="text-sm text-sky-600 dark:text-sky-400">
          ‹ Blocks
        </Link>
        <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">
          {errorText(block.error)}
        </p>
      </section>
    );
  }

  const b = block.data;
  const group = groupOf(b);
  const shownVersion = b.version;
  const activeOfKind = all.data?.find((x) => x.kind === b.kind && x.status === 'active');
  const queuedBehind = all.data?.find((x) => x.queuedAfterBlockId === b.id);
  const isDraft = b.status === 'draft';
  const busy = act.isPending;
  const pause = b.pause;
  const today = deviceToday();
  const resume = (extend: boolean) =>
    act.mutate(async () => {
      await resumeBlock(id, extend);
      return { id };
    });

  return (
    <section className="py-6">
      <Link to="/blocks" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ Blocks
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">{b.name}</h1>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400" data-testid="block-status">
        {[BLOCK_KIND_LABELS[b.kind], STATUS_TEXT[group], blockDates(b)].filter(Boolean).join(' · ')}
      </p>
      {group === 'queued' && activeOfKind && (
        <p className="mt-1 text-sm">
          Starts after{' '}
          <Link to={`/blocks/${activeOfKind.id}`} className="text-sky-600 dark:text-sky-400">
            {activeOfKind.name}
          </Link>
          {activeOfKind.endDate ? ` ends (${formatDate(activeOfKind.endDate)})` : ' is archived'}.
        </p>
      )}
      {queuedBehind && (
        <p className="mt-1 text-sm">
          Next up:{' '}
          <Link to={`/blocks/${queuedBehind.id}`} className="text-sky-600 dark:text-sky-400">
            {queuedBehind.name}
          </Link>
        </p>
      )}
      {b.originBlockId && (
        <p className="mt-1 text-sm">
          <Link to={`/blocks/${b.originBlockId}`} className="text-sky-600 dark:text-sky-400">
            Re-run of an earlier block
          </Link>
        </p>
      )}

      <Card className="mt-4 space-y-3">
        {isDraft && !b.queuedAfterBlockId && (
          <>
            <label className="block text-sm font-medium">
              Start date
              <input
                type="date"
                className={inputClass}
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>
            <Button
              disabled={busy}
              onClick={() => act.mutate(() => activateBlock(id, startDate || undefined))}
            >
              Activate
            </Button>
            {activeOfKind && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => act.mutate(() => queueBlock(id))}
              >
                Queue after {activeOfKind.name}
              </Button>
            )}
          </>
        )}
        {b.status === 'active' && !pause && !pausing && (
          <Button variant="secondary" disabled={busy} onClick={() => setPausing(true)}>
            Pause
          </Button>
        )}
        {b.status === 'active' && !pause && pausing && (
          <PauseForm
            label="Pause block"
            showExtend={b.endDate !== null}
            onCancel={() => setPausing(false)}
            onSubmit={async (body) => {
              await pauseBlock(id, body);
              setPausing(false);
              await qc.invalidateQueries({ queryKey: BLOCKS_KEY });
              await qc.invalidateQueries({ queryKey: ['today'] });
            }}
          />
        )}
        {pause && (
          <div className="space-y-2" data-testid="block-pause">
            <p className="text-sm">
              {pause.startDate > today ? 'Pause planned from' : 'Paused since'}{' '}
              {formatDate(pause.startDate)}
              {pause.endDate ? ` until ${formatDate(pause.endDate)}` : ''}
              {pause.reason ? ` · ${pause.reason}` : ''}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => resume(false)}>
                {pause.startDate > today ? 'Cancel pause' : 'Resume'}
              </Button>
              {b.endDate && pause.startDate <= today && (
                <Button variant="secondary" disabled={busy} onClick={() => resume(true)}>
                  Resume, push end back
                </Button>
              )}
            </div>
          </div>
        )}
        {group === 'queued' && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => act.mutate(() => unqueueBlock(id))}
          >
            Remove from queue
          </Button>
        )}
        {b.status !== 'archived' && (
          <Link
            to={`/blocks/${id}/edit`}
            className="flex min-h-12 w-full items-center justify-center rounded-xl bg-slate-200 px-4 font-medium dark:bg-slate-700"
          >
            Edit
          </Link>
        )}
        {!isDraft && (
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => act.mutate(() => rerunBlock(id, 'original'))}
            >
              Re-run original
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => act.mutate(() => rerunBlock(id, 'latest'))}
            >
              Re-run latest
            </Button>
          </div>
        )}
        <Button
          variant="secondary"
          disabled={busy}
          onClick={async () => {
            setError('');
            try {
              const name = await downloadExport(id, shownVersion);
              setNotice(`Downloaded ${name}`);
            } catch (err) {
              setError(errorText(err));
            }
          }}
        >
          Export JSON (v{shownVersion})
        </Button>
        {b.status !== 'archived' && (
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Archive ${b.name}? It cannot be edited afterwards.`)) {
                act.mutate(() => archiveBlock(id));
              }
            }}
          >
            Archive
          </Button>
        )}
        <ErrorText>{error}</ErrorText>
        {notice && <p className="text-sm text-slate-500">{notice}</p>}
      </Card>

      <div className="mt-6 flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Definition</h2>
        <label className="text-sm">
          <span className="sr-only">Revision</span>
          <select
            aria-label="Revision"
            className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-900"
            value={shownVersion}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVersion(v === b.latestVersion ? undefined : v);
            }}
          >
            {[...b.revisions].reverse().map((r) => (
              <option key={r.id} value={r.version}>
                v{r.version}
                {r.version === b.latestVersion ? ' (latest)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Card className="mt-2">
        <DefinitionView
          definition={b.definition}
          resolve={(value) => {
            const item = b.items[value];
            if (!item) return { name: value, note: 'missing' };
            return { name: item.name, note: item.archived ? 'archived' : undefined };
          }}
        />
      </Card>

      {b.pauses.length > 0 && (
        <>
          <h2 className="mt-6 text-lg font-semibold">Pauses</h2>
          <ul
            aria-label="Pauses"
            className="mt-2 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white text-sm shadow-sm dark:divide-slate-700 dark:bg-slate-800"
          >
            {[...b.pauses].reverse().map((p) => (
              <li key={p.id} className="px-4 py-2.5">
                {formatDate(p.startDate)} – {p.endDate ? formatDate(p.endDate) : 'ongoing'}
                {p.reason ? ` · ${p.reason}` : ''}
                {p.extendEnd ? ' · end pushed back' : ''}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2 className="mt-6 text-lg font-semibold">Revisions</h2>
      <ul className="mt-2 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white text-sm shadow-sm dark:divide-slate-700 dark:bg-slate-800">
        {[...b.revisions].reverse().map((r) => (
          <li key={r.id} className="px-4 py-2.5">
            <span className="font-medium">v{r.version}</span> ·{' '}
            {REASON_LABELS[r.reason] ?? r.reason} · effective {formatDate(r.effectiveFrom)}
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              {formatDateTime(r.createdAt)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
