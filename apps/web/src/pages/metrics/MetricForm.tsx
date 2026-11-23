import { METRIC_KINDS, WEEKDAYS, type MetricKind, type MetricReminder } from '@replan/shared';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { errorText } from '../../lib/blocks';

export const KIND_TEXT: Record<MetricKind, string> = {
  number: 'Number',
  scale: 'Scale',
  text: 'Text',
};

export interface MetricFormValue {
  name: string;
  unit: string;
  valueKind: MetricKind;
  scaleMin: string;
  scaleMax: string;
  reminder: MetricReminder;
}

/** Name, unit, kind (fixed after creation), scale bounds and reminder. */
export function MetricForm({
  initial,
  kindFixed,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: MetricFormValue;
  kindFixed: boolean;
  submitLabel: string;
  onSubmit: (v: MetricFormValue) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [v, setV] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<MetricFormValue>) => setV((cur) => ({ ...cur, ...patch }));
  const reminderTime = v.reminder.type === 'none' ? '08:00' : v.reminder.time;

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      await onSubmit(v);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium">
        Name
        <input
          className={inputClass}
          value={v.name}
          maxLength={80}
          onChange={(e) => set({ name: e.target.value })}
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm font-medium">
          Kind
          <select
            className={inputClass}
            disabled={kindFixed}
            value={v.valueKind}
            onChange={(e) => set({ valueKind: e.target.value as MetricKind })}
          >
            {METRIC_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_TEXT[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Unit (optional)
          <input
            className={inputClass}
            value={v.unit}
            maxLength={20}
            placeholder="kg, %, cm"
            onChange={(e) => set({ unit: e.target.value })}
          />
        </label>
      </div>
      {v.valueKind === 'scale' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm font-medium">
            Scale from
            <input
              className={inputClass}
              inputMode="numeric"
              value={v.scaleMin}
              onChange={(e) => set({ scaleMin: e.target.value })}
            />
          </label>
          <label className="block text-sm font-medium">
            to
            <input
              className={inputClass}
              inputMode="numeric"
              value={v.scaleMax}
              onChange={(e) => set({ scaleMax: e.target.value })}
            />
          </label>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm font-medium">
          Reminder
          <select
            className={inputClass}
            value={v.reminder.type}
            onChange={(e) => {
              const type = e.target.value as MetricReminder['type'];
              set({
                reminder:
                  type === 'none'
                    ? { type }
                    : type === 'daily'
                      ? { type, time: reminderTime }
                      : { type, weekday: 'mon', time: reminderTime },
              });
            }}
          >
            <option value="none">None</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
          </select>
        </label>
        {v.reminder.type !== 'none' && (
          <label className="block text-sm font-medium">
            At
            <input
              type="time"
              className={inputClass}
              value={reminderTime}
              onChange={(e) =>
                set({ reminder: { ...v.reminder, time: e.target.value } as MetricReminder })
              }
            />
          </label>
        )}
      </div>
      {v.reminder.type === 'weekly' && (
        <label className="block text-sm font-medium">
          On
          <select
            className={inputClass}
            value={v.reminder.weekday}
            onChange={(e) =>
              set({
                reminder: { ...v.reminder, weekday: e.target.value } as MetricReminder,
              })
            }
          >
            {WEEKDAYS.map((d) => (
              <option key={d} value={d}>
                {d[0]!.toUpperCase() + d.slice(1)}
              </option>
            ))}
          </select>
        </label>
      )}
      {v.reminder.type !== 'none' && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Reminders arrive as notifications once they are turned on in Settings.
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      <div className={onCancel ? 'grid grid-cols-2 gap-2' : ''}>
        <Button disabled={busy || !v.name.trim()} onClick={() => void submit()}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}

export const toNum = (s: string): number | null => (s.trim() === '' ? null : Number(s));
