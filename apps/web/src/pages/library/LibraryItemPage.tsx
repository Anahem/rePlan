import {
  LIBRARY_KINDS,
  LOG_TYPES,
  MOVEMENT_PATTERNS,
  type LibraryItem,
  type LibraryKind,
} from '@replan/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Button, Card, ErrorText, formatDateTime, inputClass } from '../../components/ui';
import { ApiError } from '../../lib/api';
import {
  KIND_LABELS,
  LIBRARY_KEY,
  createLibraryItem,
  getLibraryItem,
  listLibrary,
  mergeLibraryItems,
  setLibraryArchived,
  splitList,
  updateLibraryItem,
} from '../../lib/library';

const LOG_TYPE_LABELS: Record<(typeof LOG_TYPES)[number], string> = {
  weight_reps: 'Weight × reps',
  bodyweight_reps: 'Bodyweight reps',
  timed: 'Timed',
  distance_time: 'Distance and time',
};

interface Form {
  kind: LibraryKind;
  name: string;
  tags: string;
  aliases: string;
  // exercise
  logType: string;
  perSide: boolean;
  primary: string;
  secondary: string;
  movement: string;
  equipment: string;
  category: string;
  // product / staple
  brand: string;
  unit: string;
  notes: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : '');

function formFrom(item: LibraryItem | null, kind: LibraryKind): Form {
  const d = item?.data ?? {};
  return {
    kind: item?.kind ?? kind,
    name: item?.name ?? '',
    tags: item?.tags.join(', ') ?? '',
    aliases: item?.aliases.join(', ') ?? '',
    logType: str(d.log_type) || 'weight_reps',
    perSide: d.per_side === true,
    primary: list(d.primary_muscles),
    secondary: list(d.secondary_muscles),
    movement: str(d.movement_pattern),
    equipment: str(d.equipment),
    category: str(d.category),
    brand: str(d.brand),
    unit: str(d.unit),
    notes: str(d.notes),
  };
}

const orNull = (s: string) => (s.trim() === '' ? null : s.trim());

function dataFrom(f: Form): Record<string, unknown> {
  if (f.kind === 'exercise') {
    return {
      log_type: f.logType,
      per_side: f.perSide,
      primary_muscles: splitList(f.primary),
      secondary_muscles: splitList(f.secondary),
      movement_pattern: orNull(f.movement),
      equipment: orNull(f.equipment),
      category: orNull(f.category),
    };
  }
  if (f.kind === 'product') return { brand: orNull(f.brand), notes: orNull(f.notes) };
  return { unit: orNull(f.unit), notes: orNull(f.notes) };
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'name_taken') {
      return `That name is already in the library${err.issues[0] ? ` (${err.issues[0].message.replace(/^Already used by /, '')})` : ''}.`;
    }
    if (err.code === 'bad_request' && err.issues.length > 0) {
      return err.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    }
    if (err.code === 'merged') return 'This item was merged into another and can’t be changed.';
  }
  return 'Could not save. Try again.';
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-4 block text-sm font-medium first:mt-0">
      {label}
      {children}
    </label>
  );
}

/** Create or edit a library item, archive it, or merge it into another (SPEC §6). */
export function LibraryItemPage() {
  const { id } = useParams();
  const isNew = id === undefined;
  const item = useQuery({
    queryKey: [...LIBRARY_KEY, 'item', id],
    queryFn: () => getLibraryItem(id!),
    enabled: !isNew,
  });
  if (!isNew && item.isPending) return <section className="py-6" aria-busy="true" />;
  if (!isNew && item.isError) {
    return (
      <section className="py-6">
        <Link to="/more/library" className="text-sm text-sky-600 dark:text-sky-400">
          ‹ Library
        </Link>
        <p className="mt-4">This item could not be loaded.</p>
      </section>
    );
  }
  // Remount the editor per item so its form starts from that item's values.
  return <Editor key={id ?? 'new'} item={item.data ?? null} />;
}

function Editor({ item }: { item: LibraryItem | null }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const kindParam = params.get('kind');
  const initialKind = (LIBRARY_KINDS as readonly string[]).includes(kindParam ?? '')
    ? (kindParam as LibraryKind)
    : 'exercise';
  const [form, setForm] = useState<Form>(() => formFrom(item, initialKind));
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [merging, setMerging] = useState(false);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: value }));
  };

  const refresh = () => queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        tags: splitList(form.tags),
        aliases: splitList(form.aliases),
        data: dataFrom(form),
      };
      return item
        ? updateLibraryItem(item.id, body)
        : createLibraryItem({ ...body, kind: form.kind });
    },
    onSuccess: async (saved) => {
      setError('');
      await refresh();
      if (!item) void navigate(`/more/library/${saved.id}`, { replace: true });
      else {
        setForm(formFrom(saved, saved.kind));
        setSaved(true);
      }
    },
    onError: (err) => setError(errorText(err)),
  });

  const archive = useMutation({
    mutationFn: (archived: boolean) => setLibraryArchived(item!.id, archived),
    onSuccess: () => refresh(),
    onError: (err) => setError(errorText(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  const merged = item?.mergedIntoId ?? null;
  const readOnly = merged !== null;

  return (
    <section className="py-6">
      <Link to="/more/library" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ Library
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">
        {item ? item.name : `New ${KIND_LABELS[form.kind].one.toLowerCase()}`}
      </h1>
      {item && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {KIND_LABELS[item.kind].one} ·{' '}
          {item.source === 'seed'
            ? 'from the exercise seed'
            : `added ${formatDateTime(item.createdAt)}`}
          {item.archivedAt ? ' · archived' : ''}
        </p>
      )}
      {merged && (
        <p
          role="status"
          className="mt-3 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/40 dark:text-amber-100"
        >
          Merged into another item.{' '}
          <Link className="underline" to={`/more/library/${merged}`}>
            Open it
          </Link>
        </p>
      )}

      <form onSubmit={submit}>
        <Card className="mt-4">
          <fieldset disabled={readOnly}>
            {!item && (
              <Field label="Kind">
                <select
                  className={inputClass}
                  value={form.kind}
                  onChange={(e) => set('kind', e.target.value as LibraryKind)}
                >
                  {LIBRARY_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABELS[k].one}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field label="Name">
              <input
                className={inputClass}
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                required
                maxLength={120}
              />
            </Field>
            <Field label="Tags (comma-separated)">
              <input
                className={inputClass}
                value={form.tags}
                onChange={(e) => set('tags', e.target.value)}
                autoCapitalize="none"
                placeholder="e.g. quadriceps, barbell"
              />
            </Field>
            <Field label="Aliases (comma-separated)">
              <input
                className={inputClass}
                value={form.aliases}
                onChange={(e) => set('aliases', e.target.value)}
                placeholder="Other spellings used in imports"
              />
            </Field>

            {form.kind === 'exercise' && (
              <>
                <Field label="Log type">
                  <select
                    className={inputClass}
                    value={form.logType}
                    onChange={(e) => set('logType', e.target.value)}
                  >
                    {LOG_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {LOG_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </Field>
                <label className="mt-4 flex min-h-10 items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    checked={form.perSide}
                    onChange={(e) => set('perSide', e.target.checked)}
                  />
                  One side at a time (reps per side)
                </label>
                <Field label="Movement pattern">
                  <select
                    className={inputClass}
                    value={form.movement}
                    onChange={(e) => set('movement', e.target.value)}
                  >
                    <option value="">Not set</option>
                    {MOVEMENT_PATTERNS.map((m) => (
                      <option key={m} value={m}>
                        {m.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Primary muscles">
                  <input
                    className={inputClass}
                    value={form.primary}
                    onChange={(e) => set('primary', e.target.value)}
                    autoCapitalize="none"
                  />
                </Field>
                <Field label="Secondary muscles">
                  <input
                    className={inputClass}
                    value={form.secondary}
                    onChange={(e) => set('secondary', e.target.value)}
                    autoCapitalize="none"
                  />
                </Field>
                <Field label="Equipment">
                  <input
                    className={inputClass}
                    value={form.equipment}
                    onChange={(e) => set('equipment', e.target.value)}
                    autoCapitalize="none"
                  />
                </Field>
                <Field label="Category">
                  <input
                    className={inputClass}
                    value={form.category}
                    onChange={(e) => set('category', e.target.value)}
                    autoCapitalize="none"
                  />
                </Field>
              </>
            )}
            {form.kind === 'product' && (
              <Field label="Brand">
                <input
                  className={inputClass}
                  value={form.brand}
                  onChange={(e) => set('brand', e.target.value)}
                />
              </Field>
            )}
            {form.kind === 'staple' && (
              <Field label="Unit">
                <input
                  className={inputClass}
                  value={form.unit}
                  onChange={(e) => set('unit', e.target.value)}
                  placeholder="e.g. scoop"
                />
              </Field>
            )}
            {form.kind !== 'exercise' && (
              <Field label="Notes">
                <textarea
                  className={`${inputClass} min-h-20 py-2`}
                  value={form.notes}
                  onChange={(e) => set('notes', e.target.value)}
                />
              </Field>
            )}
          </fieldset>
        </Card>
        {!readOnly && (
          <Button type="submit" className="mt-4" disabled={save.isPending}>
            {item ? 'Save changes' : 'Add to library'}
          </Button>
        )}
        {saved && (
          <p
            role="status"
            className="mt-2 text-center text-sm text-emerald-700 dark:text-emerald-400"
          >
            Saved
          </p>
        )}
        <ErrorText>{error}</ErrorText>
      </form>

      {item && !readOnly && (
        <div className="mt-8 space-y-3">
          <Button
            variant="secondary"
            disabled={archive.isPending}
            onClick={() => archive.mutate(item.archivedAt === null)}
          >
            {item.archivedAt === null ? 'Archive' : 'Restore from archive'}
          </Button>
          <Button variant="secondary" onClick={() => setMerging((m) => !m)}>
            Merge into another item…
          </Button>
          {merging && <MergePicker item={item} onError={(e) => setError(errorText(e))} />}
        </div>
      )}
    </section>
  );
}

function MergePicker({ item, onError }: { item: LibraryItem; onError: (e: unknown) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: [...LIBRARY_KEY, 'merge-search', item.kind, q],
    queryFn: () => listLibrary({ kind: item.kind, q: q.trim() || undefined, limit: 20 }),
    enabled: q.trim().length > 0,
  });
  const merge = useMutation({
    mutationFn: (targetId: string) => mergeLibraryItems(item.id, targetId),
    onSuccess: async (target) => {
      await queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void navigate(`/more/library/${target.id}`, { replace: true });
    },
    onError,
  });

  return (
    <Card>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Pick the item to keep. “{item.name}” becomes one of its aliases and is archived.
      </p>
      <input
        type="search"
        aria-label="Find item to keep"
        className={`${inputClass} mt-3`}
        placeholder="Search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <ul
        aria-label="Merge targets"
        className="mt-2 divide-y divide-slate-200 dark:divide-slate-700"
      >
        {results.data?.items
          .filter((t) => t.id !== item.id)
          .map((t) => (
            <li key={t.id} className="flex min-h-12 items-center justify-between gap-2">
              <span>{t.name}</span>
              <Button
                variant="link"
                disabled={merge.isPending}
                onClick={() => {
                  if (
                    window.confirm(`Merge “${item.name}” into “${t.name}”? This can’t be undone.`)
                  ) {
                    merge.mutate(t.id);
                  }
                }}
              >
                Keep this
              </Button>
            </li>
          ))}
      </ul>
    </Card>
  );
}
