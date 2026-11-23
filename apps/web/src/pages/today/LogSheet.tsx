import {
  SET_FIELDS,
  SET_TYPES,
  logPayloadSchema,
  payloadIssues,
  type BlockKind,
  type LogSet,
  type LogType,
  type PayloadIssue,
  type Prefill,
  type SetType,
  type SlotLog,
  type TodayItem,
} from '@replan/shared';
import { useState } from 'react';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, inputClass } from '../../components/ui';
import { formatDate } from '../../lib/blocks';
import { preparePhoto, savePost } from '../../lib/journal';
import { deleteLog, saveLog, type LogTarget } from '../../lib/today';

const SET_TYPE_LABELS: Record<SetType, string> = {
  warmup: 'Warm-up',
  working: 'Working',
  drop: 'Drop',
  superset: 'Superset',
};

type Field = 'weight_kg' | 'reps' | 'duration_s' | 'distance_m';
interface Row {
  set_type: SetType;
  weight_kg: string;
  reps: string;
  duration_s: string;
  distance_m: string;
}

const emptyRow = (type: SetType = 'working'): Row => ({
  set_type: type,
  weight_kg: '',
  reps: '',
  duration_s: '',
  distance_m: '',
});
const rowFrom = (s: LogSet): Row => ({
  set_type: s.set_type,
  weight_kg: s.weight_kg?.toString() ?? '',
  reps: s.reps?.toString() ?? '',
  duration_s: s.duration_s?.toString() ?? '',
  distance_m: s.distance_m?.toString() ?? '',
});
const toNumber = (v: string): number | null => {
  if (v.trim() === '') return null;
  const n = Number(v.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

function fieldsFor(logType: LogType): Field[] {
  const { required, optional } = SET_FIELDS[logType];
  const order: Field[] = ['weight_kg', 'reps', 'duration_s', 'distance_m'];
  return order.filter((f) => required.includes(f) || optional.includes(f));
}

function fieldLabel(f: Field, perSide: boolean, logType: LogType): string {
  if (f === 'weight_kg') return logType === 'bodyweight_reps' ? 'Added kg' : 'kg';
  if (f === 'reps') return perSide ? 'Reps/side' : 'Reps';
  if (f === 'duration_s') return 'Seconds';
  return 'Metres';
}

/** Prefill line (SPEC §5.6): grey from this block, amber with the block's name from another. */
export function PrefillNote({ prefill }: { prefill: Prefill | undefined }) {
  if (!prefill || prefill.source === 'none') {
    return (
      <p data-testid="prefill-note" className="text-xs text-slate-500 dark:text-slate-400">
        First time logging this.
      </p>
    );
  }
  const other = prefill.source === 'other_block';
  return (
    <div
      data-testid="prefill-note"
      data-source={prefill.source}
      className={`text-xs ${other ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}
    >
      {prefill.date && (
        <p>
          Last: {formatDate(prefill.date)}
          {other &&
            ` in ${prefill.blockName}${prefill.purposeTag ? ` (${prefill.purposeTag})` : ''}`}
        </p>
      )}
      {prefill.setsOnly && (
        <p>
          Sets only on {formatDate(prefill.setsOnly.date)}: {prefill.setsOnly.setCount} sets
        </p>
      )}
    </div>
  );
}

/** Sets table with placeholders, Same as last, + Set and the Sets only switch. */
export function SetsEditor({
  item,
  prefill,
  rows,
  setRows,
  setsOnly,
  setSetsOnly,
  setCount,
  setSetCount,
}: {
  item: TodayItem;
  prefill: Prefill | undefined;
  rows: Row[];
  setRows: (r: Row[]) => void;
  setsOnly: boolean;
  setSetsOnly: (v: boolean) => void;
  setCount: string;
  setSetCount: (v: string) => void;
}) {
  const logType = item.logType ?? 'weight_reps';
  const fields = fieldsFor(logType);
  const last = prefill?.sets ?? [];
  const amber = prefill?.source === 'other_block';
  const ph = amber
    ? 'placeholder:text-amber-500/80 dark:placeholder:text-amber-400/70'
    : 'placeholder:text-slate-400';
  const update = (i: number, patch: Partial<Row>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const countHint = prefill?.setsOnly?.setCount ?? (last.length || undefined);

  return (
    <div className="space-y-3">
      <PrefillNote prefill={prefill} />
      <label className="flex min-h-10 items-center justify-between gap-2 text-sm font-medium">
        Sets only
        <input
          type="checkbox"
          role="switch"
          className="h-6 w-6"
          checked={setsOnly}
          onChange={(e) => setSetsOnly(e.target.checked)}
        />
      </label>
      {setsOnly ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="One set fewer"
            className="min-h-12 min-w-12 rounded-xl bg-slate-200 text-xl dark:bg-slate-700"
            onClick={() => setSetCount(String(Math.max(1, (toNumber(setCount) ?? 1) - 1)))}
          >
            −
          </button>
          <input
            aria-label="Set count"
            inputMode="numeric"
            className={`${inputClass} !mt-0 text-center ${ph}`}
            placeholder={countHint ? String(countHint) : '0'}
            value={setCount}
            onChange={(e) => setSetCount(e.target.value)}
          />
          <button
            type="button"
            aria-label="One set more"
            className="min-h-12 min-w-12 rounded-xl bg-slate-200 text-xl dark:bg-slate-700"
            onClick={() => setSetCount(String((toNumber(setCount) ?? 0) + 1))}
          >
            +
          </button>
        </div>
      ) : (
        <>
          <ol aria-label="Sets" className="space-y-2">
            {rows.map((r, i) => {
              const hint = last[i];
              return (
                <li key={i} className="flex items-end gap-1.5">
                  <span className="w-5 pb-3 text-xs text-slate-500">{i + 1}</span>
                  <label className="w-24 shrink-0 text-xs">
                    Type
                    <select
                      aria-label={`Set ${i + 1} type`}
                      className={`${inputClass} !px-1 text-sm`}
                      value={r.set_type}
                      onChange={(e) => update(i, { set_type: e.target.value as SetType })}
                    >
                      {SET_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {SET_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {fields.map((f) => (
                    <label key={f} className="min-w-0 flex-1 text-xs">
                      {fieldLabel(f, item.perSide, logType)}
                      <input
                        aria-label={`Set ${i + 1} ${fieldLabel(f, item.perSide, logType)}`}
                        inputMode="decimal"
                        className={`${inputClass} !px-2 ${ph}`}
                        placeholder={hint?.[f] != null ? String(hint[f]) : ''}
                        value={r[f]}
                        onChange={(e) => update(i, { [f]: e.target.value })}
                      />
                    </label>
                  ))}
                  <button
                    type="button"
                    aria-label={`Remove set ${i + 1}`}
                    className="min-h-12 px-1 text-red-600 disabled:opacity-30 dark:text-red-400"
                    disabled={rows.length === 1}
                    onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ol>
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="secondary"
              disabled={last.length === 0}
              onClick={() => setRows(last.map(rowFrom))}
            >
              Same as last
            </Button>
            <Button
              variant="secondary"
              onClick={() => setRows([...rows, emptyRow(rows.at(-1)?.set_type ?? 'working')])}
            >
              + Set
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function useSetsState(previous: SlotLog | null, prefill: Prefill | undefined) {
  const [rows, setRows] = useState<Row[]>(() => {
    if (previous?.payload.sets.length) return previous.payload.sets.map(rowFrom);
    const n = Math.max(1, prefill?.sets.length ?? 0);
    return Array.from({ length: n }, (_, i) => emptyRow(prefill?.sets[i]?.set_type ?? 'working'));
  });
  const [setsOnly, setSetsOnly] = useState(previous?.detailLevel === 'sets_only');
  const [setCount, setSetCount] = useState(previous?.payload.set_count?.toString() ?? '');
  const payload = () =>
    setsOnly
      ? { sets: [], set_count: toNumber(setCount) }
      : {
          sets: rows.map((r) => ({
            set_type: r.set_type,
            weight_kg: toNumber(r.weight_kg),
            reps: toNumber(r.reps),
            duration_s: toNumber(r.duration_s),
            distance_m: toNumber(r.distance_m),
          })),
        };
  return { rows, setRows, setsOnly, setSetsOnly, setCount, setSetCount, payload };
}

/**
 * Log sheets (SPEC §6): sets for workouts, notes for skincare, free text with
 * staple quick-picks for diet. Nothing is saved until Save; placeholders never are.
 */
export function LogSheet({
  kind,
  title,
  target,
  status,
  item,
  prefill,
  previous,
  staples,
  blockName,
  onClose,
}: {
  blockName?: string;
  kind: BlockKind;
  title: string;
  target: LogTarget;
  status: 'done' | 'swapped';
  item: TodayItem | null;
  prefill: Prefill | undefined;
  previous: SlotLog | null;
  staples: { id: string; name: string }[];
  onClose: () => void;
}) {
  const sets = useSetsState(previous, prefill);
  const [text, setText] = useState(previous?.payload.text ?? '');
  const [notes, setNotes] = useState(previous?.payload.notes ?? '');
  const [issues, setIssues] = useState<PayloadIssue[]>([]);
  const [busy, setBusy] = useState(false);
  const [photoNote, setPhotoNote] = useState('');

  /** The diet photo button: a journal post on the same block and date (SPEC §6). */
  const addPhoto = async (files: FileList | null) => {
    if (!files?.length) return;
    setPhotoNote('Preparing…');
    try {
      const photos = [];
      for (const f of Array.from(files)) photos.push(await preparePhoto(f));
      await savePost({
        blockId: target.blockId,
        blockName: blockName ?? '',
        kind,
        date: target.date,
        text: null,
        photos,
      });
      setPhotoNote(
        `${photos.length === 1 ? 'Photo' : `${photos.length} photos`} added to the journal.`,
      );
    } catch {
      setPhotoNote('Could not read that photo.');
    }
  };

  const save = async () => {
    const raw = {
      ...(kind === 'workout' ? sets.payload() : { sets: [] }),
      text: kind === 'diet' ? text.trim() || null : null,
      notes: notes.trim() || null,
    };
    const parsed = logPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      setIssues(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }
    const detail = kind === 'workout' && sets.setsOnly ? 'sets_only' : 'full';
    const found = payloadIssues(kind, status, detail, parsed.data, item?.logType ?? 'weight_reps');
    if (found.length) {
      setIssues(found);
      return;
    }
    setBusy(true);
    await saveLog(target, {
      status,
      actualItemId: item?.id ?? null,
      detailLevel: detail,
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
        {kind === 'workout' && item && (
          <SetsEditor
            item={item}
            prefill={prefill}
            rows={sets.rows}
            setRows={sets.setRows}
            setsOnly={sets.setsOnly}
            setSetsOnly={sets.setSetsOnly}
            setCount={sets.setCount}
            setSetCount={sets.setSetCount}
          />
        )}
        {kind === 'diet' && (
          <div>
            <label className="block text-sm font-medium">
              What you ate
              <textarea
                rows={3}
                className={`${inputClass} py-2`}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            {staples.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Staples">
                {staples.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className="rounded-full bg-slate-200 px-3 py-1.5 text-sm dark:bg-slate-700"
                    onClick={() => setText((t) => (t.trim() ? `${t.trim()}, ${s.name}` : s.name))}
                  >
                    + {s.name}
                  </button>
                ))}
              </div>
            )}
            <label className="mt-3 inline-flex min-h-10 cursor-pointer items-center rounded-lg bg-slate-200 px-3 text-sm font-medium dark:bg-slate-700">
              Photo
              <input
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                aria-label="Add a meal photo"
                onChange={(e) => {
                  void addPhoto(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            {photoNote && (
              <p role="status" className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                {photoNote}
              </p>
            )}
          </div>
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
        {issues.length > 0 && (
          <ErrorText>
            {issues.map((i) => (
              <span key={i.path} className="block">
                {i.message}
              </span>
            ))}
          </ErrorText>
        )}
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
