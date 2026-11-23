import type { PauseBody } from '@replan/shared';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { deviceToday, errorText } from '../../lib/blocks';

/**
 * Start, optional end, reason and "push the end back" for a pause (SPEC §5.10). Used for one
 * block and for "Pause all".
 */
export function PauseForm({
  label,
  showExtend,
  onSubmit,
  onCancel,
}: {
  label: string;
  showExtend: boolean;
  onSubmit: (body: PauseBody) => Promise<unknown>;
  onCancel: () => void;
}) {
  const today = deviceToday();
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [extend, setExtend] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      await onSubmit({
        start_date: start || undefined,
        end_date: end || null,
        reason: reason.trim() || null,
        extend_end: extend,
      });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" role="group" aria-label={label}>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm font-medium">
          From
          <input
            type="date"
            className={inputClass}
            min={today}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label className="block text-sm font-medium">
          Until (optional)
          <input
            type="date"
            className={inputClass}
            min={start || today}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      <label className="block text-sm font-medium">
        Reason (optional)
        <input
          className={inputClass}
          maxLength={200}
          placeholder="Travel, illness…"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {showExtend && (
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" checked={extend} onChange={(e) => setExtend(e.target.checked)} />
          Push the end date back by the paused days
        </label>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={busy} onClick={() => void submit()}>
          {label}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
