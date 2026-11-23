import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { BLOCK_KIND_LABELS, errorText } from '../../lib/blocks';
import { analysisKey, fetchAnalysis, type AnalysisFilters } from '../../lib/analysis';
import {
  AdherenceView,
  CompareView,
  DietView,
  HistoryView,
  MetricsView,
  PrsView,
  ReplanView,
  SetsView,
  SkincareView,
  SwapsView,
  VolumeView,
} from './Views';

const VIEWS = {
  adherence: { label: 'Adherence', View: AdherenceView },
  sets: { label: 'Sets', View: SetsView },
  volume: { label: 'Volume', View: VolumeView },
  prs: { label: 'PRs', View: PrsView },
  history: { label: 'History', View: HistoryView },
  swaps: { label: 'Swaps', View: SwapsView },
  skincare: { label: 'Skincare', View: SkincareView },
  diet: { label: 'Diet', View: DietView },
  metrics: { label: 'Metrics', View: MetricsView },
  compare: { label: 'Compare', View: CompareView },
  replan: { label: 'Replan', View: ReplanView },
} as const;
type ViewKey = keyof typeof VIEWS;

const field =
  'min-h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900';

/** Analysis (SPEC §9): one view at a time, with date, block and purpose filters. */
export function Analysis() {
  const [params, setParams] = useSearchParams();
  const view = (
    (params.get('view') ?? 'adherence') in VIEWS ? (params.get('view') ?? 'adherence') : 'adherence'
  ) as ViewKey;
  const filters: AnalysisFilters = {
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
    blockId: params.get('block') ?? undefined,
    purposeTag: params.get('tag') ?? undefined,
  };
  // Read the live URL: two changes in a row must not undo each other.
  const set = (k: string, v: string | undefined) => {
    const next = new URLSearchParams(window.location.search);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const q = useQuery({
    queryKey: analysisKey(filters),
    queryFn: () => fetchAnalysis(filters),
    retry: false,
    placeholderData: (prev) => prev,
  });
  const a = q.data;
  const { View } = VIEWS[view];

  return (
    <section className="space-y-4 py-6">
      <h1 className="text-2xl font-semibold">Analysis</h1>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="Filters">
        <label className="text-xs text-slate-500 dark:text-slate-400">
          From
          <input
            type="date"
            className={field}
            value={a?.from ?? filters.from ?? ''}
            max={a?.to}
            onChange={(e) => set('from', e.target.value)}
          />
        </label>
        <label className="text-xs text-slate-500 dark:text-slate-400">
          To
          <input
            type="date"
            className={field}
            value={a?.to ?? filters.to ?? ''}
            min={a?.from}
            onChange={(e) => set('to', e.target.value)}
          />
        </label>
        <label className="text-xs text-slate-500 dark:text-slate-400">
          Block
          <select
            className={field}
            value={filters.blockId ?? ''}
            onChange={(e) => set('block', e.target.value || undefined)}
          >
            <option value="">All blocks</option>
            {a?.allBlocks.map((b) => (
              <option key={b.id} value={b.id}>
                {BLOCK_KIND_LABELS[b.kind]}: {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-500 dark:text-slate-400">
          Purpose
          <select
            className={field}
            value={filters.purposeTag ?? ''}
            onChange={(e) => set('tag', e.target.value || undefined)}
          >
            <option value="">Any purpose</option>
            {a?.purposeTags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      </div>
      <nav aria-label="Views" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {(Object.keys(VIEWS) as ViewKey[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-current={k === view ? 'page' : undefined}
            onClick={() => set('view', k === 'adherence' ? undefined : k)}
            className={`min-h-9 shrink-0 rounded-full px-3 text-sm font-medium ${
              k === view ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-700'
            }`}
          >
            {VIEWS[k].label}
          </button>
        ))}
      </nav>
      {q.isPending && <p className="text-slate-500">Loading…</p>}
      {q.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {errorText(q.error)}
        </p>
      )}
      {a && <View a={a} />}
    </section>
  );
}
