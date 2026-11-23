import {
  ITEM_KIND_FOR_BLOCK,
  LOG_TYPES,
  type CsvPreview,
  type ImportFix,
  type ImportPreview,
  type UnmatchedName,
} from '@replan/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { DefinitionView } from '../components/DefinitionView';
import { Button, Card, ErrorText, inputClass } from '../components/ui';
import {
  BLOCKS_KEY,
  confirmBlockImport,
  confirmLibraryCsv,
  errorText,
  previewBlockImport,
  previewLibraryCsv,
  rejectImport,
} from '../lib/blocks';
import { KIND_LABELS, LIBRARY_KEY, listLibrary, splitList } from '../lib/library';

const LOG_TYPE_LABELS: Record<(typeof LOG_TYPES)[number], string> = {
  weight_reps: 'Weight × reps',
  bodyweight_reps: 'Bodyweight reps',
  timed: 'Timed',
  distance_time: 'Distance and time',
};

function FileOrPaste({
  label,
  accept,
  value,
  onChange,
}: {
  label: string;
  accept: string;
  value: string;
  onChange: (text: string) => void;
}) {
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onChange(await file.text());
    e.target.value = '';
  };
  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium">
        Choose a file
        <input
          type="file"
          accept={accept}
          aria-label={`${label} file`}
          className="mt-1 block w-full text-sm"
          onChange={onFile}
        />
      </label>
      <label className="block text-sm font-medium">
        Or paste
        <textarea
          aria-label={label}
          rows={8}
          spellCheck={false}
          className={`${inputClass} py-2 font-mono text-xs`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
    </div>
  );
}

// ---- block JSON ------------------------------------------------------------

interface FixDraft {
  action: 'map' | 'create' | '';
  itemId: string;
  tags: string;
  logType: string;
  perSide: boolean;
}

function UnmatchedRow({
  u,
  itemKind,
  fix,
  onChange,
}: {
  u: UnmatchedName;
  itemKind: 'exercise' | 'product' | 'staple';
  fix: FixDraft;
  onChange: (f: FixDraft) => void;
}) {
  const [q, setQ] = useState('');
  const search = useQuery({
    queryKey: [...LIBRARY_KEY, 'list', { kind: itemKind, q, importMap: true }],
    queryFn: () => listLibrary({ kind: itemKind, q, archived: 'include', limit: 20 }),
    enabled: q.trim().length > 1,
    placeholderData: keepPreviousData,
  });
  const options = [
    ...u.suggestions.map((s) => ({
      id: s.id,
      name: s.name,
      hint: `${Math.round(s.score * 100)}%`,
    })),
    ...(q.trim().length > 1 ? (search.data?.items ?? []) : [])
      .filter((i) => !u.suggestions.some((s) => s.id === i.id))
      .map((i) => ({ id: i.id, name: i.name, hint: '' })),
  ];
  const label = `"${u.name}"`;
  return (
    <li className="space-y-2 rounded-xl border border-amber-300 p-3 dark:border-amber-700">
      <p className="font-medium">
        {u.name}{' '}
        <span className="text-xs font-normal text-slate-500">
          used in {u.paths.length} {u.paths.length === 1 ? 'slot' : 'slots'}
        </span>
      </p>
      <div role="radiogroup" aria-label={`Fix for ${label}`} className="flex gap-4 text-sm">
        <label className="flex items-center gap-1.5">
          <input
            type="radio"
            checked={fix.action === 'map'}
            onChange={() => onChange({ ...fix, action: 'map' })}
          />
          Map to existing
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="radio"
            checked={fix.action === 'create'}
            onChange={() => onChange({ ...fix, action: 'create' })}
          />
          Create new
        </label>
      </div>
      {fix.action === 'map' && (
        <div className="space-y-2">
          <input
            type="search"
            aria-label={`Search library for ${label}`}
            placeholder="Search the library"
            className={inputClass}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select
            aria-label={`Map ${label} to`}
            className={inputClass}
            value={fix.itemId}
            onChange={(e) => onChange({ ...fix, itemId: e.target.value })}
          >
            <option value="">Choose an item</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
                {o.hint ? ` (${o.hint})` : ''}
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            “{u.name}” is saved as an alias of the item you choose.
          </p>
        </div>
      )}
      {fix.action === 'create' && (
        <div className="space-y-2">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            New {KIND_LABELS[itemKind].one.toLowerCase()} named “{u.name}”.
          </p>
          <label className="block text-sm font-medium">
            Tags
            <input
              aria-label={`Tags for ${label}`}
              className={inputClass}
              value={fix.tags}
              onChange={(e) => onChange({ ...fix, tags: e.target.value })}
            />
          </label>
          {itemKind === 'exercise' && (
            <>
              <label className="block text-sm font-medium">
                Log type
                <select
                  aria-label={`Log type for ${label}`}
                  className={inputClass}
                  value={fix.logType}
                  onChange={(e) => onChange({ ...fix, logType: e.target.value })}
                >
                  {LOG_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {LOG_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={fix.perSide}
                  onChange={(e) => onChange({ ...fix, perSide: e.target.checked })}
                />
                Per side (reps counted per side)
              </label>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function toFix(f: FixDraft): ImportFix | null {
  if (f.action === 'map') return f.itemId ? { action: 'map', itemId: f.itemId } : null;
  if (f.action === 'create') {
    const fix: Extract<ImportFix, { action: 'create' }> = {
      action: 'create',
      tags: splitList(f.tags),
    };
    if (f.logType) {
      fix.log_type = f.logType as (typeof LOG_TYPES)[number];
      fix.per_side = f.perSide;
    }
    return fix;
  }
  return null;
}

function BlockImport() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [fixes, setFixes] = useState<Record<string, FixDraft>>({});
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const check = useMutation({
    mutationFn: () => previewBlockImport(raw),
    onMutate: () => {
      setError('');
      setDone('');
    },
    onSuccess: (p) => {
      setPreview(p);
      setFixes(
        Object.fromEntries(
          p.unmatched.map((u) => [
            u.name,
            {
              action: u.suggestions.length ? 'map' : 'create',
              itemId: u.suggestions[0]?.id ?? '',
              tags: u.tags.join(', '),
              logType: p.definition?.kind === 'workout' ? 'weight_reps' : '',
              perSide: false,
            } satisfies FixDraft,
          ]),
        ),
      );
    },
    onError: (err) => setError(errorText(err)),
  });

  const confirm = useMutation({
    mutationFn: () => {
      const body: Record<string, ImportFix> = {};
      for (const [name, f] of Object.entries(fixes)) {
        const fix = toFix(f);
        if (fix) body[name] = fix;
      }
      return confirmBlockImport(preview!.importId, body);
    },
    onSuccess: async ({ blockId }) => {
      await qc.invalidateQueries({ queryKey: BLOCKS_KEY });
      await qc.invalidateQueries({ queryKey: LIBRARY_KEY });
      navigate(`/blocks/${blockId}`);
    },
    onError: (err) => setError(errorText(err)),
  });

  const reject = useMutation({
    mutationFn: () => rejectImport(preview!.importId),
    onSuccess: () => {
      setPreview(null);
      setDone('Import rejected. Nothing was saved.');
    },
    onError: (err) => setError(errorText(err)),
  });

  const allFixed = preview?.unmatched.every((u) => fixes[u.name] && toFix(fixes[u.name]!)) ?? false;
  const itemKind = preview?.definition ? ITEM_KIND_FOR_BLOCK[preview.definition.kind] : 'exercise';

  return (
    <div className="space-y-4">
      <Card>
        <FileOrPaste
          label="Block JSON"
          accept=".json,application/json"
          value={raw}
          onChange={(t) => {
            setRaw(t);
            setPreview(null);
          }}
        />
        <Button
          className="mt-3"
          disabled={!raw.trim() || check.isPending}
          onClick={() => check.mutate()}
        >
          Preview
        </Button>
        <ErrorText>{!preview ? error : ''}</ErrorText>
        {done && <p className="mt-3 text-sm text-slate-500">{done}</p>}
      </Card>

      {preview && !preview.valid && (
        <Card>
          <h2 className="font-semibold text-red-600 dark:text-red-400">
            This block can’t be imported
          </h2>
          <ul aria-label="Import errors" className="mt-2 space-y-1 text-sm">
            {preview.errors.map((e, i) => (
              <li key={i}>
                <code className="text-xs">{e.path || '(file)'}</code>: {e.message}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-slate-500">Fix the file and preview it again.</p>
        </Card>
      )}

      {preview?.valid && preview.definition && (
        <>
          <Card>
            <h2 className="text-lg font-semibold">{preview.definition.name}</h2>
            <div className="mt-2">
              <DefinitionView
                definition={preview.definition}
                resolve={(name) => {
                  const item = preview.matched[name];
                  if (item)
                    return { name: item.name, note: item.archived ? 'archived' : undefined };
                  return { name, note: 'unmatched' };
                }}
              />
            </div>
          </Card>

          {preview.warnings.length > 0 && (
            <Card>
              <h2 className="font-semibold text-amber-600 dark:text-amber-400">Warnings</h2>
              <ul aria-label="Import warnings" className="mt-2 space-y-1 text-sm">
                {preview.warnings.map((w, i) => (
                  <li key={i}>
                    <code className="text-xs">{w.path}</code>: {w.message}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {preview.unmatched.length > 0 && (
            <Card>
              <h2 className="font-semibold">
                {preview.unmatched.length} unmatched{' '}
                {preview.unmatched.length === 1 ? 'name' : 'names'}
              </h2>
              <ul aria-label="Unmatched names" className="mt-2 space-y-3">
                {preview.unmatched.map((u) => (
                  <UnmatchedRow
                    key={u.name}
                    u={u}
                    itemKind={itemKind}
                    fix={fixes[u.name]!}
                    onChange={(f) => setFixes((cur) => ({ ...cur, [u.name]: f }))}
                  />
                ))}
              </ul>
            </Card>
          )}

          <div className="space-y-2">
            <Button disabled={!allFixed || confirm.isPending} onClick={() => confirm.mutate()}>
              Import as draft
            </Button>
            <Button variant="danger" className="w-full" onClick={() => reject.mutate()}>
              Reject the whole import
            </Button>
            <ErrorText>{error}</ErrorText>
          </div>
        </>
      )}
    </div>
  );
}

// ---- library CSV -----------------------------------------------------------

function LibraryCsvImport() {
  const qc = useQueryClient();
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const check = useMutation({
    mutationFn: () => previewLibraryCsv(raw),
    onMutate: () => {
      setError('');
      setDone('');
    },
    onSuccess: setPreview,
    onError: (err) => setError(errorText(err)),
  });
  const confirm = useMutation({
    mutationFn: () => confirmLibraryCsv(preview!.importId),
    onSuccess: async ({ created }) => {
      await qc.invalidateQueries({ queryKey: LIBRARY_KEY });
      setPreview(null);
      setRaw('');
      setDone(`Added ${created} ${created === 1 ? 'item' : 'items'} to the library.`);
    },
    onError: (err) => setError(errorText(err)),
  });
  const reject = useMutation({
    mutationFn: () => rejectImport(preview!.importId),
    onSuccess: () => {
      setPreview(null);
      setDone('Import rejected. Nothing was saved.');
    },
  });

  const newRows = preview?.rows.filter((r) => r.status === 'new').length ?? 0;
  const badRows = preview?.rows.filter((r) => r.status === 'error').length ?? 0;
  const STATUS = { new: 'New', exists: 'Already in library', error: 'Error' };

  return (
    <div className="space-y-4">
      <Card>
        <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
          Columns: <code>name,kind,tags,aliases,log_type,per_side,equipment,primary_muscles</code>.
          Separate list values with <code>;</code>.
        </p>
        <FileOrPaste
          label="Library CSV"
          accept=".csv,text/csv"
          value={raw}
          onChange={(t) => {
            setRaw(t);
            setPreview(null);
          }}
        />
        <Button
          className="mt-3"
          disabled={!raw.trim() || check.isPending}
          onClick={() => check.mutate()}
        >
          Preview
        </Button>
        <ErrorText>{error}</ErrorText>
        {done && <p className="mt-3 text-sm text-slate-500">{done}</p>}
      </Card>

      {preview && (
        <Card>
          {preview.errors.length > 0 && (
            <ul className="mb-2 space-y-1 text-sm text-red-600 dark:text-red-400">
              {preview.errors.map((e, i) => (
                <li key={i}>{e.message}</li>
              ))}
            </ul>
          )}
          <p className="text-sm">
            {newRows} new · {preview.rows.length - newRows - badRows} already there · {badRows} with
            errors
          </p>
          {badRows > 0 && (
            <p className="mt-1 text-xs text-slate-500">Rows with errors are skipped.</p>
          )}
          <ul
            aria-label="CSV rows"
            className="mt-2 divide-y divide-slate-200 text-sm dark:divide-slate-700"
          >
            {preview.rows.map((r) => (
              <li key={r.line} className="py-1.5">
                <span className="font-medium">{r.name || `Line ${r.line}`}</span>{' '}
                <span className="text-xs text-slate-500">
                  {r.kind} · {STATUS[r.status]}
                  {r.errors.length
                    ? `: ${r.errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join('; ')}`
                    : ''}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 space-y-2">
            <Button disabled={newRows === 0 || confirm.isPending} onClick={() => confirm.mutate()}>
              Add {newRows} {newRows === 1 ? 'item' : 'items'}
            </Button>
            <Button variant="danger" className="w-full" onClick={() => reject.mutate()}>
              Reject
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}

/** More → Import (SPEC §4): block JSON with matching and preview, or a library CSV. */
export function ImportPage() {
  const [tab, setTab] = useState<'block' | 'csv'>('block');
  return (
    <section className="py-6">
      <Link to="/more" className="text-sm text-sky-600 dark:text-sky-400">
        ‹ More
      </Link>
      <h1 className="mt-1 text-2xl font-semibold">Import</h1>
      <div role="tablist" aria-label="Import type" className="mt-4 grid grid-cols-2 gap-2">
        {(
          [
            ['block', 'Block JSON'],
            ['csv', 'Library CSV'],
          ] as const
        ).map(([t, label]) => (
          <button
            key={t}
            role="tab"
            type="button"
            aria-selected={tab === t}
            className={`min-h-10 rounded-lg text-sm font-medium ${
              tab === t ? 'bg-sky-600 text-white' : 'bg-slate-200 dark:bg-slate-700'
            }`}
            onClick={() => setTab(t)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-4">{tab === 'block' ? <BlockImport /> : <LibraryCsvImport />}</div>
    </section>
  );
}
