import { BLOCK_KINDS, type BlockSummary } from '@replan/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Card } from '../../components/ui';
import { BLOCKS_KEY, BLOCK_KIND_LABELS, formatDate, listBlocks, pauseAll } from '../../lib/blocks';
import { PauseForm } from './PauseForm';

type Group = 'active' | 'queued' | 'draft' | 'archived';
const GROUP_LABELS: Record<Group, string> = {
  active: 'Active',
  queued: 'Queued',
  draft: 'Drafts',
  archived: 'Archived',
};

export function groupOf(b: BlockSummary): Group {
  if (b.status === 'draft' && b.queuedAfterBlockId) return 'queued';
  return b.status;
}

export function blockDates(b: BlockSummary): string {
  if (!b.startDate) return '';
  return b.endDate
    ? `${formatDate(b.startDate)} – ${formatDate(b.endDate)}`
    : `from ${formatDate(b.startDate)}`;
}

/** Blocks tab (SPEC §6): lists by kind, then active, queued, drafts, archived. */
export function BlocksList() {
  const blocks = useQuery({ queryKey: [...BLOCKS_KEY, 'list'], queryFn: listBlocks });
  const qc = useQueryClient();
  const [pausing, setPausing] = useState(false);
  const [notice, setNotice] = useState('');
  const pausable = (blocks.data ?? []).filter((b) => b.status === 'active' && !b.pause);

  return (
    <section className="py-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Blocks</h1>
        <div className="flex gap-2">
          <Link
            to="/more/import"
            className="rounded-lg bg-slate-200 px-3 py-2 text-sm font-medium dark:bg-slate-700"
          >
            Import
          </Link>
          <Link
            to="/blocks/new"
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white"
          >
            + New block
          </Link>
        </div>
      </div>

      {pausable.length > 0 && !pausing && (
        <button
          type="button"
          className="mt-3 min-h-10 text-sm font-medium text-sky-600 dark:text-sky-400"
          onClick={() => {
            setNotice('');
            setPausing(true);
          }}
        >
          Pause all active blocks
        </button>
      )}
      {pausing && (
        <Card className="mt-3">
          <PauseForm
            label="Pause all"
            showExtend={pausable.some((b) => b.endDate !== null)}
            onCancel={() => setPausing(false)}
            onSubmit={async (body) => {
              const made = await pauseAll(body);
              setPausing(false);
              setNotice(`Paused ${made.length} ${made.length === 1 ? 'block' : 'blocks'}.`);
              await qc.invalidateQueries({ queryKey: BLOCKS_KEY });
              await qc.invalidateQueries({ queryKey: ['today'] });
            }}
          />
        </Card>
      )}
      {notice && (
        <p role="status" className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          {notice}
        </p>
      )}

      {blocks.isPending && <p className="mt-6 text-sm text-slate-500">Loading…</p>}
      {blocks.isError && (
        <p role="alert" className="mt-6 text-sm text-red-600 dark:text-red-400">
          Could not load blocks.
        </p>
      )}

      {BLOCK_KINDS.map((kind) => {
        const ofKind = (blocks.data ?? []).filter((b) => b.kind === kind);
        return (
          <div key={kind} className="mt-6">
            <h2 className="text-lg font-semibold">{BLOCK_KIND_LABELS[kind]}</h2>
            {ofKind.length === 0 && blocks.data && (
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                No blocks yet.{' '}
                <Link to={`/blocks/new?kind=${kind}`} className="text-sky-600 dark:text-sky-400">
                  Build one
                </Link>
              </p>
            )}
            {(['active', 'queued', 'draft', 'archived'] as const).map((group) => {
              const items = ofKind.filter((b) => groupOf(b) === group);
              if (items.length === 0) return null;
              return (
                <div key={group} className="mt-2">
                  <h3 className="text-xs font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
                    {GROUP_LABELS[group]}
                  </h3>
                  <ul
                    aria-label={`${BLOCK_KIND_LABELS[kind]} ${GROUP_LABELS[group].toLowerCase()}`}
                    className="mt-1 divide-y divide-slate-200 overflow-hidden rounded-2xl bg-white shadow-sm dark:divide-slate-700 dark:bg-slate-800"
                  >
                    {items.map((b) => (
                      <li key={b.id}>
                        <Link to={`/blocks/${b.id}`} className="block min-h-12 px-4 py-2.5">
                          <span className="font-medium">{b.name}</span>
                          <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">
                            {[
                              b.purposeTag,
                              blockDates(b),
                              `v${b.latestVersion}`,
                              b.pause ? 'paused' : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
