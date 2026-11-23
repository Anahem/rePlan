import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { errorText } from '../../lib/blocks';
import { onSynced } from '../../lib/offline';
import { PENDING_KEY, fetchPending, sendReplan } from '../../lib/replan';
import { useOnline } from '../../lib/useOnline';

/**
 * The Replan (n) button (SPEC §6): hidden at 0, disabled offline. Pressing it
 * shows what changed and asks before sending.
 */
export function ReplanButton() {
  const online = useOnline();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const q = useQuery({ queryKey: PENDING_KEY, queryFn: fetchPending, retry: false });
  useEffect(() => onSynced(() => void qc.invalidateQueries({ queryKey: PENDING_KEY })), [qc]);
  const send = useMutation({
    mutationFn: sendReplan,
    onSuccess: (id) => {
      void qc.invalidateQueries({ queryKey: PENDING_KEY });
      void navigate(`/replan/${id}`);
    },
  });

  const p = q.data;
  if (!p) return null;
  const latest = p.latest;
  const open = latest && (latest.status === 'received' || latest.undecided > 0);
  return (
    <div className="mt-3 space-y-2">
      {open && (
        <Link
          to={`/replan/${latest.id}`}
          className="flex min-h-10 items-center justify-between rounded-lg bg-sky-50 px-3 text-sm font-medium text-sky-900 dark:bg-sky-950 dark:text-sky-100"
        >
          {latest.status === 'received'
            ? 'Replan running…'
            : `Review replan (${latest.undecided} ${latest.undecided === 1 ? 'block' : 'blocks'})`}
          <span aria-hidden>›</span>
        </Link>
      )}
      {p.count > 0 && p.available && !confirming && (
        <Button
          variant="secondary"
          disabled={!online || latest?.status === 'received'}
          onClick={() => {
            send.reset();
            setConfirming(true);
          }}
        >
          Replan ({p.count})
        </Button>
      )}
      {p.count > 0 && !online && (
        <p className="text-xs text-slate-500 dark:text-slate-400">Replan needs a connection.</p>
      )}
      {confirming && (
        <div
          role="dialog"
          aria-label="Send replan"
          className="rounded-xl bg-white p-4 shadow-sm dark:bg-slate-800"
        >
          <p className="font-medium">
            Send {p.count} {p.count === 1 ? 'change' : 'changes'} to the AI?
          </p>
          <ul className="mt-2 max-h-40 list-disc overflow-y-auto pl-5 text-sm text-slate-600 dark:text-slate-300">
            {p.items.slice(0, 12).map((i, n) => (
              <li key={n}>{i.text}</li>
            ))}
            {p.items.length > 12 && <li>…and {p.items.length - 12} more</li>}
          </ul>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Once the server confirms, late logging is locked for days up to yesterday. Fixing a
            logged value still works. This month: £{p.cap.spentGbp.toFixed(2)} of £
            {p.cap.capGbp.toFixed(2)}.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button disabled={!online || send.isPending} onClick={() => send.mutate()}>
              {send.isPending ? 'Sending…' : 'Send'}
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
          {send.error && (
            <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
              {send.error instanceof ApiError
                ? errorText(send.error)
                : 'Could not reach the server. Nothing was sent and nothing is locked.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
