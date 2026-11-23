import { RATING_LABELS, type Proposal, type ReviewChange } from '@replan/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Button, Card, ErrorText } from '../../components/ui';
import { BLOCK_KIND_LABELS, errorText, formatDate } from '../../lib/blocks';
import { PENDING_KEY, decide, fetchReplan, replanKey, retryReplan } from '../../lib/replan';
import { TODAY_KEY } from '../../lib/today';
import { useOnline } from '../../lib/useOnline';

const RATING_CLASS: Record<string, string> = {
  on_plan: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200',
  partly: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
  off: 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200',
};

const STATUS_TEXT: Record<Proposal['status'], string> = {
  pending: 'Waiting for you',
  accepted: 'Accepted',
  edited: 'Accepted with changes',
  rejected: 'Rejected',
};

interface Edit {
  to_item_id?: string;
  to_date?: string;
}

function where(c: ReviewChange) {
  return [formatDate(c.date), c.session_name, c.slot_label].filter(Boolean).join(' · ');
}

function ChangeRow({
  c,
  ticked,
  onTick,
  edit,
  onEdit,
  editable,
  today,
  endDate,
}: {
  c: ReviewChange;
  ticked: boolean;
  onTick: (v: boolean) => void;
  edit: Edit | undefined;
  onEdit: (e: Edit) => void;
  editable: boolean;
  today: string;
  endDate: string | null;
}) {
  const id = `change-${c.change_id}`;
  const after =
    c.type === 'swap' && edit?.to_item_id
      ? (c.alternatives.find((a) => a.id === edit.to_item_id)?.name ?? c.after)
      : c.type === 'move' && edit?.to_date
        ? `Moved to ${formatDate(edit.to_date)}`
        : c.type === 'move' && c.to_date
          ? `Moved to ${formatDate(c.to_date)}`
          : c.after;
  return (
    <li className="flex gap-3 py-3" aria-label={`Change ${c.change_id}`}>
      {editable && (
        <input
          id={id}
          type="checkbox"
          className="mt-1 size-5 shrink-0"
          checked={ticked}
          onChange={(e) => onTick(e.target.checked)}
        />
      )}
      <label htmlFor={id} className="min-w-0 flex-1">
        <p className="text-xs text-slate-500 dark:text-slate-400">{where(c)}</p>
        {c.type === 'estimate' && c.estimate ? (
          <>
            <p className="truncate font-medium">{c.before}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${RATING_CLASS[c.estimate.rating]}`}
              >
                {RATING_LABELS[c.estimate.rating]}
              </span>
              <span>
                {c.estimate.kcal_low}–{c.estimate.kcal_high} kcal
              </span>
            </p>
          </>
        ) : (
          <p className="font-medium">
            {c.before} → {after}
          </p>
        )}
        {c.reason && <p className="text-sm text-slate-600 dark:text-slate-300">{c.reason}</p>}
        {c.flagged && (
          <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
            {c.type === 'estimate'
              ? 'You changed this meal after sending. Not ticked.'
              : 'Logged after you sent this replan. Not ticked.'}
          </p>
        )}
      </label>
      {editable && c.type === 'swap' && c.alternatives.length > 1 && (
        <select
          aria-label={`Item for ${c.change_id}`}
          className="min-h-10 max-w-36 self-center rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
          value={edit?.to_item_id ?? c.to_item_id ?? ''}
          onChange={(e) =>
            onEdit({ to_item_id: e.target.value === c.to_item_id ? undefined : e.target.value })
          }
        >
          {c.alternatives.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      )}
      {editable && c.type === 'move' && (
        <input
          type="date"
          aria-label={`Date for ${c.change_id}`}
          className="min-h-10 self-center rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
          min={today}
          max={endDate ?? undefined}
          value={edit?.to_date ?? c.to_date ?? ''}
          onChange={(e) =>
            onEdit({ to_date: e.target.value === c.to_date ? undefined : e.target.value })
          }
        />
      )}
    </li>
  );
}

function ProposalCard({ p, requestId }: { p: Proposal; requestId: string }) {
  const qc = useQueryClient();
  const online = useOnline();
  const [ticked, setTicked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(p.changes.map((c) => [c.change_id, !c.flagged])),
  );
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const today = new Date().toISOString().slice(0, 10);
  const pending = p.status === 'pending';

  const mutation = useMutation({
    mutationFn: (action: 'accept' | 'accept_selected' | 'reject') =>
      decide(
        p.id,
        action === 'accept_selected'
          ? {
              action,
              change_ids: p.changes.filter((c) => ticked[c.change_id]).map((c) => c.change_id),
              edits: Object.entries(edits)
                .filter(([cid, e]) => ticked[cid] && (e.to_item_id || e.to_date))
                .map(([change_id, e]) => ({ change_id, ...e })),
            }
          : { action },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: replanKey(requestId) });
      void qc.invalidateQueries({ queryKey: PENDING_KEY });
      void qc.invalidateQueries({ queryKey: TODAY_KEY });
    },
  });

  const plan = p.changes.filter((c) => c.type !== 'estimate');
  const estimates = p.changes.filter((c) => c.type === 'estimate');
  const decision = p.decision as {
    accepted?: string[];
    skipped?: { change_id: string; reason: string }[];
    action?: string;
  } | null;
  const anyTicked = p.changes.some((c) => ticked[c.change_id]);
  const row = (c: ReviewChange) => (
    <ChangeRow
      key={c.change_id}
      c={c}
      editable={pending}
      ticked={!!ticked[c.change_id]}
      onTick={(v) => setTicked((t) => ({ ...t, [c.change_id]: v }))}
      edit={edits[c.change_id]}
      onEdit={(e) => setEdits((x) => ({ ...x, [c.change_id]: e }))}
      today={today}
      endDate={p.blockEndDate}
    />
  );

  return (
    <Card>
      <section aria-label={`Proposal for ${p.blockName}`}>
        <p className="text-xs font-medium tracking-wide text-slate-500 uppercase dark:text-slate-400">
          {BLOCK_KIND_LABELS[p.kind]}
        </p>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{p.blockName}</h2>
          <span
            className="text-xs text-slate-500 dark:text-slate-400"
            data-testid="proposal-status"
          >
            {STATUS_TEXT[p.status]}
          </span>
        </div>
        {p.summary && <p className="mt-1 text-slate-700 dark:text-slate-200">{p.summary}</p>}

        {plan.length > 0 && (
          <ul className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">{plan.map(row)}</ul>
        )}
        {estimates.length > 0 && (
          <>
            <h3 className="mt-4 text-sm font-semibold">Meal estimates</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Rough guidelines, not measurements.
            </p>
            <ul className="mt-1 divide-y divide-slate-200 dark:divide-slate-700">
              {estimates.map(row)}
            </ul>
          </>
        )}
        {p.changes.length === 0 && (
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">Nothing to change.</p>
        )}

        {p.validationErrors.length > 0 && (
          <details className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            <summary>
              {p.validationErrors.length} suggested{' '}
              {p.validationErrors.length === 1 ? 'change' : 'changes'} dropped
            </summary>
            <ul className="mt-1 list-disc pl-5">
              {p.validationErrors.map((e, i) => (
                <li key={i}>{e.message}</li>
              ))}
            </ul>
          </details>
        )}

        {!pending && decision && (
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            {decision.action === 'superseded'
              ? 'Closed by a newer replan.'
              : p.status === 'rejected'
                ? 'Nothing changed.'
                : `${decision.accepted?.length ?? 0} applied.`}
            {decision.skipped?.length
              ? ` ${decision.skipped.length} could not be applied: ${decision.skipped
                  .map((s) => s.reason.toLowerCase())
                  .join('; ')}.`
              : ''}
          </p>
        )}

        {pending && (
          <div className="mt-4 grid grid-cols-3 gap-2">
            <Button
              disabled={!online || mutation.isPending}
              onClick={() => mutation.mutate('accept')}
            >
              Accept
            </Button>
            <Button
              variant="secondary"
              className="text-sm"
              disabled={!online || mutation.isPending || !anyTicked}
              onClick={() => mutation.mutate('accept_selected')}
            >
              Accept selected
            </Button>
            <Button
              variant="secondary"
              disabled={!online || mutation.isPending}
              onClick={() => mutation.mutate('reject')}
            >
              Reject
            </Button>
          </div>
        )}
        <ErrorText>{mutation.error ? errorText(mutation.error) : null}</ErrorText>
      </section>
    </Card>
  );
}

/** Replan review (SPEC §6, §7 step 5): one card per affected block. */
export function ReplanReview() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const online = useOnline();
  const q = useQuery({
    queryKey: replanKey(id),
    queryFn: () => fetchReplan(id),
    retry: false,
    refetchInterval: (query) => (query.state.data?.status === 'received' ? 1500 : false),
  });
  const retry = useMutation({
    mutationFn: () => retryReplan(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: replanKey(id) }),
  });
  const r = q.data;
  const locks = r ? [...new Set(Object.values(r.lockThrough))].sort() : [];

  return (
    <section className="space-y-4 py-6">
      <div>
        <Link to="/" className="text-sm text-sky-600 dark:text-sky-400">
          ← Today
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">Replan</h1>
        {locks.length > 0 && (
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Late logging is locked through {formatDate(locks.at(-1)!)}. Corrections still work.
          </p>
        )}
      </div>
      {q.isPending && <p className="text-slate-500">Loading…</p>}
      {q.error && <ErrorText>{errorText(q.error)}</ErrorText>}
      {r?.status === 'received' && (
        <Card>
          <p role="status" className="font-medium">
            Working on it…
          </p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            The AI is reading your last two weeks. This usually takes under a minute.
          </p>
        </Card>
      )}
      {r?.status === 'failed' && (
        <Card>
          <p role="alert" className="font-medium text-red-700 dark:text-red-300">
            Replan failed: {r.error ?? 'unknown error'}
          </p>
          <div className="mt-3">
            <Button disabled={!online || retry.isPending} onClick={() => retry.mutate()}>
              Try again
            </Button>
          </div>
          <ErrorText>{retry.error ? errorText(retry.error) : null}</ErrorText>
        </Card>
      )}
      {r?.status === 'completed' &&
        r.proposals.map((p) => <ProposalCard key={p.id} p={p} requestId={r.id} />)}
      {r?.status === 'completed' && r.costGbp !== null && (
        <p className="text-center text-xs text-slate-500 dark:text-slate-400">
          Cost £{r.costGbp.toFixed(3)}
        </p>
      )}
    </section>
  );
}
