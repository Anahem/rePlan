import { METRIC_KINDS, type MetricKind } from '@replan/shared';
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
}

/** Name, unit, kind (fixed after creation) and scale bounds. */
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
