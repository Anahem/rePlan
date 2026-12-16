import { logPayloadSchema, type BlockKind, type SlotLog, type TodayItem } from '@replan/shared';
import { useState } from 'react';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { deleteLog, saveLog, type LogTarget } from '../../lib/today';

/** The log sheet (SPEC §6): done or swapped, with notes. Nothing is saved until Save. */
export function LogSheet({
  title,
  target,
  status,
  item,
  previous,
  onClose,
}: {
  kind: BlockKind;
  title: string;
  target: LogTarget;
  status: 'done' | 'swapped';
  item: TodayItem | null;
  previous: SlotLog | null;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState(previous?.payload.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const parsed = logPayloadSchema.safeParse({ notes: notes.trim() || null });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the notes');
      return;
    }
    setBusy(true);
    await saveLog(target, {
      status,
      actualItemId: item?.id ?? null,
      payload: parsed.data,
      previous,
    });
    onClose();
  };

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="space-y-4">
        {status === 'swapped' && (
          <p className="text-sm text-slate-500 dark:text-slate-400">Swapped in for the plan.</p>
        )}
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
        <Button disabled={busy} onClick={() => void save()}>
          Save
        </Button>
        {previous && (
          <Button
            variant="danger"
            className="w-full"
            onClick={async () => {
              await deleteLog(previous);
              onClose();
            }}
          >
            Remove this log
          </Button>
        )}
      </div>
    </Sheet>
  );
}
