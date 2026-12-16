import {
  BLOCK_KINDS,
  BLOCK_SCHEMA_VERSION,
  ITEM_KIND_FOR_BLOCK,
  WEEKDAYS,
  keyFromName,
  newId,
  normalizeTag,
  validateDefinition,
  type BlockDefinition,
  type BlockDetail,
  type BlockKind,
  type BlockSession,
  type DefinitionIssue,
  type LibraryKind,
  type Weekday,
} from '@replan/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Button, Card, ErrorText, inputClass } from '../../components/ui';
import { ApiError } from '../../lib/api';
import {
  BLOCKS_KEY,
  BLOCK_KIND_LABELS,
  WEEKDAY_LABELS,
  createBlock,
  errorText,
  getBlock,
  reviseBlock,
} from '../../lib/blocks';
import {
  copyDayToDays,
  copySessionToDays,
  daysWithSessions,
  duplicateSession,
  suggestTags,
  parseDoseSteps,
} from '../../lib/builder';
import { LIBRARY_KEY, libraryTags, listLibrary } from '../../lib/library';
import { SETTINGS_KEY, fetchSettings, purposeTags } from '../../lib/settings';

// ---- form state ------------------------------------------------------------

interface SlotForm {
  uid: string;
  key: string;
  label: string;
  tags: string[];
  /** Library item ID or ''. */
  default: string;
  guidance: string;
  /** Starting dose, free text (DECISIONS.md #98). */
  dose: string;
  /** Later doses, one per line: "5: 500 mg" = from week 5. */
  doseSteps: string;
}
interface SessionForm {
  uid: string;
  key: string;
  name: string;
  slots: SlotForm[];
}
type DurationMode = 'weeks' | 'end_date' | 'open_ended';
export interface BuilderForm {
  kind: BlockKind;
  name: string;
  purposeTag: string;
  durationMode: DurationMode;
  weeks: string;
  endDate: string;
  pattern: 'weekly' | 'daily';
  days: Record<Weekday, SessionForm[]>;
  sessions: SessionForm[];
  rules: string;
}

let uidCounter = 0;
const uid = () => `u${++uidCounter}`;

const emptySlot = (): SlotForm => ({
  uid: uid(),
  key: '',
  label: '',
  tags: [],
  default: '',
  guidance: '',
  dose: '',
  doseSteps: '',
});
const emptySession = (): SessionForm => ({ uid: uid(), key: '', name: '', slots: [emptySlot()] });
const emptyDays = (): Record<Weekday, SessionForm[]> =>
  Object.fromEntries(WEEKDAYS.map((d) => [d, []])) as unknown as Record<Weekday, SessionForm[]>;

export function emptyForm(kind: BlockKind): BuilderForm {
  return {
    kind,
    name: '',
    purposeTag: '',
    durationMode: 'weeks',
    weeks: '8',
    endDate: '',
    pattern: 'weekly',
    days: emptyDays(),
    sessions: [],
    rules: '',
  };
}

const sessionForm = (s: BlockSession): SessionForm => ({
  uid: uid(),
  key: s.key,
  name: s.name,
  slots: s.slots.map((slot) => ({
    uid: uid(),
    key: slot.key,
    label: slot.label,
    tags: [...slot.tags],
    default: slot.default ?? '',
    guidance: slot.guidance ?? '',
    dose: slot.dose ?? '',
    doseSteps: (slot.dose_steps ?? []).map((st) => `${st.from_week}: ${st.dose}`).join('\n'),
  })),
});

export function formFromDefinition(def: BlockDefinition): BuilderForm {
  const d = def.duration;
  const days = emptyDays();
  if (def.schedule.pattern === 'weekly') {
    for (const day of WEEKDAYS) days[day] = def.schedule.days[day].map(sessionForm);
  }
  return {
    kind: def.kind,
    name: def.name,
    purposeTag: def.purpose_tag ?? '',
    durationMode: 'weeks' in d ? 'weeks' : 'end_date' in d ? 'end_date' : 'open_ended',
    weeks: 'weeks' in d ? String(d.weeks) : '8',
    endDate: 'end_date' in d ? d.end_date : '',
    pattern: def.schedule.pattern,
    days,
    sessions: def.schedule.pattern === 'daily' ? def.schedule.sessions.map(sessionForm) : [],
    rules: def.rules.join('\n'),
  };
}

/** Form → definition. Missing keys are derived from names, unique where the schema needs it. */
export function definitionFromForm(f: BuilderForm): Record<string, unknown> {
  const sessions = (list: SessionForm[]) => {
    const sessionKeys = new Set(list.map((s) => s.key).filter(Boolean));
    return list.map((s) => {
      const key = s.key || keyFromName(s.name || 'session', sessionKeys);
      sessionKeys.add(key);
      const slotKeys = new Set(s.slots.map((x) => x.key).filter(Boolean));
      return {
        key,
        name: s.name,
        slots: s.slots.map((slot) => {
          const slotKey = slot.key || keyFromName(slot.label || 'slot', slotKeys);
          slotKeys.add(slotKey);
          return {
            key: slotKey,
            label: slot.label,
            tags: slot.tags,
            ...(slot.default ? { default: slot.default } : {}),
            ...(slot.guidance.trim() ? { guidance: slot.guidance } : {}),
            ...(slot.dose.trim() ? { dose: slot.dose } : {}),
            ...(slot.doseSteps.trim() ? { dose_steps: parseDoseSteps(slot.doseSteps) } : {}),
          };
        }),
      };
    });
  };
  const duration =
    f.durationMode === 'weeks'
      ? { weeks: Number(f.weeks) }
      : f.durationMode === 'end_date'
        ? { end_date: f.endDate }
        : { open_ended: true };
  return {
    schema_version: BLOCK_SCHEMA_VERSION,
    kind: f.kind,
    name: f.name,
    purpose_tag: f.purposeTag.trim() || null,
    duration,
    schedule:
      f.pattern === 'weekly'
        ? {
            pattern: 'weekly',
            days: Object.fromEntries(WEEKDAYS.map((d) => [d, sessions(f.days[d])])),
          }
        : { pattern: 'daily', sessions: sessions(f.sessions) },
    rules: f.rules
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean),
  };
}

const move = <T,>(list: T[], i: number, by: number): T[] => {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};

// ---- pieces ----------------------------------------------------------------

const smallBtn =
  'min-h-9 min-w-9 rounded-lg bg-slate-200 px-2 text-sm dark:bg-slate-700 disabled:opacity-40';

/** How many library tags show as chips before "Show all". */
const TAG_CHIPS = 12;

function TagInput({
  tags,
  onChange,
  itemKind,
  label,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  itemKind: LibraryKind;
  label: string;
}) {
  const [text, setText] = useState('');
  const [allTags, setAllTags] = useState(false);
  const known = useQuery({
    queryKey: [...LIBRARY_KEY, 'tags', itemKind],
    queryFn: () => libraryTags(itemKind),
    staleTime: 60_000,
  });
  const add = (raw: string) => {
    const t = normalizeTag(raw.replace(/,/g, ''));
    if (t && !tags.includes(t)) onChange([...tags, t]);
    setText('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add(text);
    } else if (e.key === 'Backspace' && text === '' && tags.length) {
      onChange(tags.slice(0, -1));
    }
  };
  // Library tags as tap-to-add chips: a <datalist> only shows on an iPhone
  // once you type, so the tags were easy to miss there.
  const { shown, total } = suggestTags(
    known.data ?? [],
    tags,
    text,
    allTags ? Number.POSITIVE_INFINITY : TAG_CHIPS,
  );
  return (
    <div>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {tags.map((t) => (
          <span
            key={t}
            className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 text-sm text-sky-900 dark:bg-sky-900 dark:text-sky-100"
          >
            {t}
            <button
              type="button"
              aria-label={`Remove tag ${t}`}
              className="text-sky-700 dark:text-sky-300"
              onClick={() => onChange(tags.filter((x) => x !== t))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <input
        aria-label={label}
        className={inputClass}
        placeholder="Type a new tag or filter the list"
        autoCapitalize="none"
        autoCorrect="off"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        onBlur={() => text.trim() && add(text)}
      />
      {total > 0 && (
        <div
          role="group"
          aria-label={`${label} from library`}
          className="mt-2 flex flex-wrap gap-1.5"
        >
          {shown.map((k) => (
            <button
              key={k.tag}
              type="button"
              aria-label={`Add tag ${k.tag}`}
              // Keeps the input's blur from adding half-typed text first.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(k.tag)}
              className="min-h-8 rounded-full border border-slate-300 px-2.5 text-sm font-normal text-slate-700 active:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:active:bg-slate-700"
            >
              + {k.tag} <span className="text-xs text-slate-400">{k.count}</span>
            </button>
          ))}
          {total > shown.length && (
            <button
              type="button"
              className="min-h-8 px-1 text-sm font-medium text-sky-600 dark:text-sky-400"
              onClick={() => setAllTags(true)}
            >
              Show all {total}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function DefaultPicker({
  slot,
  itemKind,
  names,
  onPick,
  label,
}: {
  slot: SlotForm;
  itemKind: LibraryKind;
  names: Record<string, string>;
  onPick: (id: string, name: string) => void;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [q, setQ] = useState('');
  const tags = showAll ? '' : slot.tags.join(',');
  const items = useQuery({
    queryKey: [...LIBRARY_KEY, 'list', { kind: itemKind, tags, q, picker: true }],
    queryFn: () =>
      listLibrary({
        kind: itemKind,
        tags: tags || undefined,
        q: q.trim() || undefined,
        limit: 100,
      }),
    placeholderData: keepPreviousData,
  });
  const options = items.data?.items ?? [];
  const current = slot.default;
  const currentName = current ? (names[current] ?? 'Current item') : 'None';
  const pick = (id: string, name: string) => {
    onPick(id, name);
    setOpen(false);
    setQ('');
  };
  const row = (selected: boolean) =>
    `flex min-h-11 w-full items-center justify-between gap-2 px-3 text-left text-base font-normal ${
      selected ? 'bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-100' : ''
    }`;
  return (
    <div>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        className={`${inputClass} flex items-center justify-between text-left font-normal`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={current ? '' : 'text-slate-400'}>{currentName}</span>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {!open && items.data && slot.tags.length > 0 && `${items.data.total} match `}
          {open ? '▴' : '▾'}
        </span>
      </button>
      {open && (
        <div className="mt-1 rounded-xl border border-slate-300 dark:border-slate-600">
          <div className="p-2">
            <input
              type="search"
              aria-label={`${label} search`}
              placeholder="Search"
              className={`${inputClass} !mt-0`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <label className="mt-2 flex items-center gap-2 text-xs font-normal text-slate-500 dark:text-slate-400">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(e) => setShowAll(e.target.checked)}
              />
              Show all (ignore tags)
              {items.data && <span>· {items.data.total} items</span>}
            </label>
          </div>
          <ul
            aria-label={`${label} options`}
            className="max-h-72 divide-y divide-slate-200 overflow-y-auto border-t border-slate-200 dark:divide-slate-700 dark:border-slate-700"
          >
            <li>
              <button
                type="button"
                aria-pressed={!current}
                className={row(!current)}
                onClick={() => pick('', '')}
              >
                None {!current && <span aria-hidden>✓</span>}
              </button>
            </li>
            {options.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  aria-pressed={o.id === current}
                  className={row(o.id === current)}
                  onClick={() => pick(o.id, o.name)}
                >
                  <span>
                    {o.name}
                    {o.tags.length > 0 && (
                      <span className="block text-xs text-slate-500 dark:text-slate-400">
                        {o.tags.join(', ')}
                      </span>
                    )}
                  </span>
                  {o.id === current && <span aria-hidden>✓</span>}
                </button>
              </li>
            ))}
            {items.data && options.length === 0 && (
              <li className="px-3 py-3 text-sm font-normal text-slate-500 dark:text-slate-400">
                No {slot.tags.length && !showAll ? 'items with these tags' : 'matches'}.
              </li>
            )}
            {items.data && items.data.total > options.length && (
              <li className="px-3 py-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                Showing {options.length} of {items.data.total}. Search to narrow.
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Weekday toggles for the copy actions. */
function DayTargets({
  label,
  from,
  action,
  note,
  onApply,
  onCancel,
}: {
  label: string;
  from?: Weekday;
  action: string;
  note?: (targets: Weekday[]) => string;
  onApply: (targets: Weekday[]) => void;
  onCancel: () => void;
}) {
  const choices = WEEKDAYS.filter((d) => d !== from);
  const [targets, setTargets] = useState<Weekday[]>([]);
  const all = targets.length === choices.length;
  const toggle = (d: Weekday) =>
    setTargets((t) => (t.includes(d) ? t.filter((x) => x !== d) : [...t, d]));
  const message = note?.(targets);
  return (
    <div
      role="group"
      aria-label={label}
      className="space-y-2 rounded-xl border border-slate-300 p-3 dark:border-slate-600"
    >
      <p className="text-sm font-medium">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {choices.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={targets.includes(d)}
            className={`min-h-10 min-w-12 rounded-lg text-sm font-medium ${
              targets.includes(d) ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-700'
            }`}
            onClick={() => toggle(d)}
          >
            {WEEKDAY_LABELS[d]}
          </button>
        ))}
        <button
          type="button"
          className="min-h-10 px-2 text-sm font-medium text-sky-600 dark:text-sky-400"
          onClick={() => setTargets(all ? [] : choices)}
        >
          {all ? 'None' : 'All'}
        </button>
      </div>
      {message && <p className="text-xs text-amber-700 dark:text-amber-400">{message}</p>}
      <div className="flex gap-2">
        <Button disabled={targets.length === 0} onClick={() => onApply(targets)}>
          {action}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function SessionsEditor({
  sessions,
  onChange,
  itemKind,
  names,
  setName,
  where,
  day,
  onCopyToDays,
}: {
  sessions: SessionForm[];
  onChange: (s: SessionForm[]) => void;
  itemKind: LibraryKind;
  names: Record<string, string>;
  setName: (id: string, name: string) => void;
  where: string;
  /** Weekly pattern only: the day shown, and how to copy a session to other days. */
  day?: Weekday;
  onCopyToDays?: (session: SessionForm, targets: Weekday[]) => void;
}) {
  // The session (by form ID) whose "Copy to days" picker is open.
  const [copying, setCopying] = useState('');
  // Confirmation under the session last copied: which days it went to.
  const [copied, setCopied] = useState<{ uid: string; text: string } | null>(null);
  const update = (i: number, s: SessionForm) => onChange(sessions.map((x, j) => (j === i ? s : x)));
  return (
    <div className="space-y-3">
      {sessions.length === 0 && (
        <p className="text-sm text-slate-500 dark:text-slate-400">Rest day. No sessions.</p>
      )}
      {sessions.map((s, i) => {
        const sLabel = `${where} session ${i + 1}`;
        const setSlot = (j: number, slot: SlotForm) =>
          update(i, { ...s, slots: s.slots.map((x, k) => (k === j ? slot : x)) });
        return (
          <Card key={s.uid} className="space-y-3 !p-4">
            <div className="flex items-end gap-2">
              <label className="block flex-1 text-sm font-medium">
                Session name
                <input
                  aria-label={`${sLabel} name`}
                  className={inputClass}
                  value={s.name}
                  placeholder="Legs, AM, Lunch…"
                  onChange={(e) => update(i, { ...s, name: e.target.value })}
                />
              </label>
              <button
                type="button"
                className={smallBtn}
                aria-label={`Move ${sLabel} up`}
                disabled={i === 0}
                onClick={() => onChange(move(sessions, i, -1))}
              >
                ↑
              </button>
              <button
                type="button"
                className={smallBtn}
                aria-label={`Move ${sLabel} down`}
                disabled={i === sessions.length - 1}
                onClick={() => onChange(move(sessions, i, 1))}
              >
                ↓
              </button>
              <button
                type="button"
                className={`${smallBtn} text-red-600 dark:text-red-400`}
                aria-label={`Remove ${sLabel}`}
                onClick={() => onChange(sessions.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
            <div className="-mt-1 flex flex-wrap gap-x-3">
              <Button
                variant="link"
                aria-label={`Duplicate ${sLabel}`}
                onClick={() => {
                  setCopied(null);
                  onChange(duplicateSession(sessions, i, uid));
                }}
              >
                Duplicate
              </Button>
              {onCopyToDays && (
                <Button
                  variant="link"
                  aria-label={`Copy ${sLabel} to other days`}
                  aria-expanded={copying === s.uid}
                  onClick={() => {
                    setCopied(null);
                    setCopying(copying === s.uid ? '' : s.uid);
                  }}
                >
                  Copy to other days
                </Button>
              )}
            </div>
            {copied?.uid === s.uid && (
              <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                {copied.text}
              </p>
            )}
            {onCopyToDays && copying === s.uid && (
              <DayTargets
                label={`Copy ${s.name || 'this session'} to`}
                from={day}
                action="Copy"
                onCancel={() => setCopying('')}
                onApply={(targets) => {
                  onCopyToDays(s, targets);
                  setCopying('');
                  const list = WEEKDAYS.filter((d) => targets.includes(d))
                    .map((d) => WEEKDAY_LABELS[d])
                    .join(', ');
                  setCopied({ uid: s.uid, text: `Added a copy to ${list}.` });
                }}
              />
            )}

            <ol className="space-y-3">
              {s.slots.map((slot, j) => {
                const label = `${sLabel} slot ${j + 1}`;
                return (
                  <li
                    key={slot.uid}
                    className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700"
                  >
                    <div className="flex items-end gap-2">
                      <label className="block flex-1 text-sm font-medium">
                        Slot label
                        <input
                          aria-label={`${label} label`}
                          className={inputClass}
                          value={slot.label}
                          placeholder="Quads, Cleanse, Main…"
                          onChange={(e) => setSlot(j, { ...slot, label: e.target.value })}
                        />
                      </label>
                      <button
                        type="button"
                        className={smallBtn}
                        aria-label={`Move ${label} up`}
                        disabled={j === 0}
                        onClick={() => update(i, { ...s, slots: move(s.slots, j, -1) })}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={smallBtn}
                        aria-label={`Move ${label} down`}
                        disabled={j === s.slots.length - 1}
                        onClick={() => update(i, { ...s, slots: move(s.slots, j, 1) })}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className={`${smallBtn} text-red-600 dark:text-red-400`}
                        aria-label={`Remove ${label}`}
                        onClick={() =>
                          update(i, { ...s, slots: s.slots.filter((_, k) => k !== j) })
                        }
                      >
                        ✕
                      </button>
                    </div>
                    <div className="text-sm font-medium">
                      Tags
                      <TagInput
                        label={`${label} tags`}
                        tags={slot.tags}
                        itemKind={itemKind}
                        onChange={(tags) => setSlot(j, { ...slot, tags })}
                      />
                    </div>
                    <div className="text-sm font-medium">
                      Default item
                      <DefaultPicker
                        label={`${label} default`}
                        slot={slot}
                        itemKind={itemKind}
                        names={names}
                        onPick={(id, name) => {
                          if (id) setName(id, name);
                          setSlot(j, { ...slot, default: id });
                        }}
                      />
                    </div>
                    <label className="block text-sm font-medium">
                      Guidance
                      <textarea
                        aria-label={`${label} guidance`}
                        rows={2}
                        className={`${inputClass} py-2`}
                        value={slot.guidance}
                        placeholder="Optional, e.g. simple carbs + some protein"
                        onChange={(e) => setSlot(j, { ...slot, guidance: e.target.value })}
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      Dose
                      <input
                        aria-label={`${label} dose`}
                        className={inputClass}
                        value={slot.dose}
                        placeholder="Optional, e.g. 2 capsules or 250 mg"
                        onChange={(e) => setSlot(j, { ...slot, dose: e.target.value })}
                      />
                    </label>
                    {(slot.dose.trim() || slot.doseSteps.trim()) && (
                      <label className="block text-sm font-medium">
                        Dose changes
                        <textarea
                          aria-label={`${label} dose changes`}
                          rows={2}
                          className={`${inputClass} py-2`}
                          value={slot.doseSteps}
                          placeholder={'Optional, one per line: week: dose\n5: 500 mg'}
                          onChange={(e) => setSlot(j, { ...slot, doseSteps: e.target.value })}
                        />
                        <span className="mt-1 block text-xs font-normal text-slate-500">
                          Week 1 starts on the block’s start date. For a change from today instead,
                          edit the dose above and save.
                        </span>
                      </label>
                    )}
                  </li>
                );
              })}
            </ol>
            <Button
              variant="link"
              onClick={() => update(i, { ...s, slots: [...s.slots, emptySlot()] })}
            >
              + Slot
            </Button>
          </Card>
        );
      })}
      <Button variant="secondary" onClick={() => onChange([...sessions, emptySession()])}>
        + Session{where.startsWith('Every') ? '' : ` on ${where}`}
      </Button>
    </div>
  );
}

// ---- page ------------------------------------------------------------------

/** Block builder (SPEC §6): create a draft or edit a block (a new revision). */
export function BlockBuilder() {
  const { id } = useParams();
  if (id) return <EditLoader id={id} />;
  return <NewBuilder />;
}

function NewBuilder() {
  const [params] = useSearchParams();
  const kindParam = params.get('kind');
  const kind = (BLOCK_KINDS as readonly string[]).includes(kindParam ?? '')
    ? (kindParam as BlockKind)
    : BLOCK_KINDS[0];
  return <BuilderScreen key={kind} initial={emptyForm(kind)} />;
}

function EditLoader({ id }: { id: string }) {
  const block = useQuery({
    queryKey: [...BLOCKS_KEY, 'detail', id, 'latest'],
    queryFn: () => getBlock(id),
  });
  if (block.isPending) return <p className="py-6 text-sm text-slate-500">Loading…</p>;
  if (block.isError) {
    return (
      <p role="alert" className="py-6 text-sm text-red-600 dark:text-red-400">
        {errorText(block.error)}
      </p>
    );
  }
  return <BuilderScreen block={block.data} initial={formFromDefinition(block.data.definition)} />;
}

function BuilderScreen({ initial, block }: { initial: BuilderForm; block?: BlockDetail }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState(initial);
  const settingsQ = useQuery({ queryKey: SETTINGS_KEY, queryFn: fetchSettings, staleTime: 60_000 });
  const [day, setDay] = useState<Weekday>('mon');
  const [copyDay, setCopyDay] = useState(false);
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.values(block?.items ?? {}).map((i) => [i.id, i.name])),
  );
  const [issues, setIssues] = useState<DefinitionIssue[]>([]);
  const [error, setError] = useState('');
  // Idempotency key for the create (SPEC §5.11): a retried save does not make two drafts.
  const [createId] = useState(newId);
  const itemKind = ITEM_KIND_FOR_BLOCK[form.kind];
  const set = <K extends keyof BuilderForm>(k: K, v: BuilderForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));
  const setName = (itemId: string, name: string) => setNames((n) => ({ ...n, [itemId]: name }));

  const save = useMutation({
    mutationFn: (definition: Record<string, unknown>) =>
      block
        ? reviseBlock(block.id, definition as never)
        : createBlock(createId, definition as never),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: BLOCKS_KEY });
      navigate(`/blocks/${saved.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.issues.length) setIssues(err.issues);
      setError(errorText(err));
    },
  });

  const submit = () => {
    setError('');
    const definition = definitionFromForm(form);
    const result = validateDefinition(definition);
    if (!result.ok) {
      setIssues(result.issues);
      setError('Fix the problems listed below.');
      return;
    }
    setIssues([]);
    save.mutate(definition);
  };

  const dayCount = (d: Weekday) => form.days[d].length;

  return (
    <section className="py-6">
      <Link
        to={block ? `/blocks/${block.id}` : '/blocks'}
        className="text-sm text-sky-600 dark:text-sky-400"
      >
        ‹ {block ? block.name : 'Blocks'}
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">{block ? 'Edit block' : 'New block'}</h1>
      {block && block.status === 'active' && (
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Saving creates revision v{block.latestVersion + 1}, effective today.
        </p>
      )}

      <Card className="mt-4 space-y-3">
        <label className="block text-sm font-medium">
          Kind
          <select
            className={inputClass}
            value={form.kind}
            disabled={Boolean(block)}
            onChange={(e) => {
              // Defaults belong to the old kind's library, so they are cleared.
              const kind = e.target.value as BlockKind;
              setForm({ ...emptyForm(kind), name: form.name, purposeTag: form.purposeTag });
            }}
          >
            {BLOCK_KINDS.map((k) => (
              <option key={k} value={k}>
                {BLOCK_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Name
          <input
            className={inputClass}
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
          />
        </label>
        <label className="block text-sm font-medium">
          Purpose tag
          <input
            className={inputClass}
            list="purpose-tags"
            value={form.purposeTag}
            onChange={(e) => set('purposeTag', e.target.value)}
          />
          <datalist id="purpose-tags">
            {(settingsQ.data?.settings.purpose_tags ?? purposeTags()).map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
        <fieldset>
          <legend className="text-sm font-medium">Duration</legend>
          <div className="mt-1 grid grid-cols-2 gap-2">
            <select
              aria-label="Duration type"
              className={`${inputClass} !mt-0`}
              value={form.durationMode}
              onChange={(e) => set('durationMode', e.target.value as DurationMode)}
            >
              <option value="weeks">Weeks</option>
              <option value="end_date">Until a date</option>
              <option value="open_ended">Open-ended</option>
            </select>
            {form.durationMode === 'weeks' && (
              <input
                aria-label="Weeks"
                type="number"
                inputMode="numeric"
                min={1}
                max={104}
                className={`${inputClass} !mt-0`}
                value={form.weeks}
                onChange={(e) => set('weeks', e.target.value)}
              />
            )}
            {form.durationMode === 'end_date' && (
              <input
                aria-label="End date"
                type="date"
                className={`${inputClass} !mt-0`}
                value={form.endDate}
                onChange={(e) => set('endDate', e.target.value)}
              />
            )}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-medium">Pattern</legend>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {(['weekly', 'daily'] as const).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={form.pattern === p}
                className={`min-h-10 rounded-lg text-sm font-medium ${
                  form.pattern === p ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-700'
                }`}
                onClick={() => set('pattern', p)}
              >
                {p === 'weekly' ? 'Weekly' : 'Every day'}
              </button>
            ))}
          </div>
        </fieldset>
      </Card>

      <h2 className="mt-6 text-lg font-semibold">Sessions</h2>
      {form.pattern === 'weekly' ? (
        <>
          <div role="tablist" aria-label="Day" className="mt-2 grid grid-cols-7 gap-1">
            {WEEKDAYS.map((d) => (
              <button
                key={d}
                role="tab"
                type="button"
                aria-selected={day === d}
                className={`min-h-10 rounded-lg text-xs font-medium ${
                  day === d ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-700'
                }`}
                onClick={() => {
                  setDay(d);
                  setCopyDay(false);
                }}
              >
                {WEEKDAY_LABELS[d]}
                {dayCount(d) > 0 && <span className="block text-[10px]">{dayCount(d)}</span>}
              </button>
            ))}
          </div>
          {form.days[day].length > 0 && (
            <div className="mt-2">
              {copyDay ? (
                <DayTargets
                  key={day}
                  label={`Copy all of ${WEEKDAY_LABELS[day]} to`}
                  from={day}
                  action="Copy day"
                  note={(targets) => {
                    const busy = daysWithSessions(form.days, targets);
                    return busy.length
                      ? `Replaces the sessions on ${busy.map((d) => WEEKDAY_LABELS[d]).join(', ')}.`
                      : '';
                  }}
                  onCancel={() => setCopyDay(false)}
                  onApply={(targets) => {
                    setForm((f) => ({ ...f, days: copyDayToDays(f.days, day, targets, uid) }));
                    setCopyDay(false);
                  }}
                />
              ) : (
                <Button variant="link" onClick={() => setCopyDay(true)}>
                  Copy all of {WEEKDAY_LABELS[day]} to other days
                </Button>
              )}
            </div>
          )}
          <div className="mt-3">
            <SessionsEditor
              key={day}
              where={WEEKDAY_LABELS[day]}
              day={day}
              sessions={form.days[day]}
              onChange={(s) => set('days', { ...form.days, [day]: s })}
              onCopyToDays={(session, targets) =>
                setForm((f) => ({ ...f, days: copySessionToDays(f.days, session, targets, uid) }))
              }
              itemKind={itemKind}
              names={names}
              setName={setName}
            />
          </div>
        </>
      ) : (
        <div className="mt-3">
          <SessionsEditor
            where="Every day"
            sessions={form.sessions}
            onChange={(s) => set('sessions', s)}
            itemKind={itemKind}
            names={names}
            setName={setName}
          />
        </div>
      )}

      <h2 className="mt-6 text-lg font-semibold">Rules</h2>
      <label className="mt-2 block text-sm">
        <span className="text-slate-500 dark:text-slate-400">
          One per line: notes for yourself, such as “No retinoid and exfoliant the same night”.
        </span>
        <textarea
          aria-label="Rules"
          rows={3}
          className={`${inputClass} py-2`}
          value={form.rules}
          onChange={(e) => set('rules', e.target.value)}
        />
      </label>

      <div className="mt-6">
        <Button disabled={save.isPending} onClick={submit}>
          {block ? 'Save revision' : 'Save draft'}
        </Button>
        <ErrorText>{error}</ErrorText>
        {issues.length > 0 && (
          <ul
            aria-label="Problems"
            className="mt-2 space-y-1 text-sm text-red-600 dark:text-red-400"
          >
            {issues.map((iss, i) => (
              <li key={i}>
                <code className="text-xs">{iss.path || '(block)'}</code>: {iss.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
