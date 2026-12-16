import { BLOCK_KINDS, SWAP_PROMPT_MODES, type BlockKind, type UserSettings } from '@replan/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Button, Card, ErrorText, inputClass } from '../components/ui';
import { errorText } from '../lib/blocks';
import { SETTINGS_KEY, fetchSettings, saveSettings } from '../lib/settings';
import { useOnline } from '../lib/useOnline';

const KIND_LABEL: Record<BlockKind, string> = {
  skincare: 'Skincare',
};

const MODE_LABEL = { total: 'Total swaps', consecutive: 'In a row' } as const;

const PHOTO_SIZES = [1280, 1920, 2560, 3200, 4096];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-3 space-y-3">{children}</div>
    </Card>
  );
}

/** More → Settings (SPEC §6). There are no reminders or notifications (DECISIONS.md #96). */
export function SettingsPage() {
  const q = useQuery({ queryKey: SETTINGS_KEY, queryFn: fetchSettings });
  return (
    <section className="space-y-4 py-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      {q.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      <ErrorText>{q.error ? errorText(q.error) : null}</ErrorText>
      {q.data && <SettingsForm initial={q.data.settings} />}
    </section>
  );
}

function SettingsForm({ initial }: { initial: UserSettings }) {
  const online = useOnline();
  const qc = useQueryClient();
  const [s, setS] = useState(initial);
  const [tag, setTag] = useState('');
  const set = <K extends keyof UserSettings>(k: K, v: UserSettings[K]) => setS({ ...s, [k]: v });
  const save = useMutation({
    mutationFn: () => saveSettings(s),
    onSuccess: (r) => {
      qc.setQueryData(SETTINGS_KEY, r);
      setS(r.settings);
    },
  });
  const dirty = JSON.stringify(s) !== JSON.stringify(initial);
  const addTag = () => {
    const t = tag.trim();
    if (t && !s.purpose_tags.some((x) => x.toLowerCase() === t.toLowerCase())) {
      set('purpose_tags', [...s.purpose_tags, t]);
    }
    setTag('');
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Section title="Days and blocks">
        <label className="block text-sm font-medium">
          Day ends at
          <select
            className={inputClass}
            value={s.day_end_hour}
            onChange={(e) => set('day_end_hour', Number(e.target.value))}
          >
            {[0, 1, 2, 3, 4, 5, 6].map((h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, '0')}:00{h === 0 ? ' (midnight)' : ''}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs font-normal text-slate-500">
            Logs before this hour count for the day before.
          </span>
        </label>
        <label className="block text-sm font-medium">
          “Ending soon” on Today (days before)
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={60}
            className={inputClass}
            value={s.block_end_reminder_days}
            onChange={(e) => set('block_end_reminder_days', Number(e.target.value))}
          />
        </label>
      </Section>

      <Section title="Default-change prompts">
        <p className="text-xs text-slate-500">
          After this many swaps to the same item, ask whether to make it the default.
        </p>
        {BLOCK_KINDS.map((kind) => (
          <fieldset key={kind} className="grid grid-cols-[5rem_1fr_5rem] items-center gap-2">
            <legend className="sr-only">{KIND_LABEL[kind]}</legend>
            <span className="text-sm font-medium">{KIND_LABEL[kind]}</span>
            <select
              aria-label={`${KIND_LABEL[kind]} mode`}
              className={`${inputClass} !mt-0`}
              value={s.swap_prompts[kind].mode}
              onChange={(e) =>
                set('swap_prompts', {
                  ...s.swap_prompts,
                  [kind]: {
                    ...s.swap_prompts[kind],
                    mode: e.target.value as (typeof SWAP_PROMPT_MODES)[number],
                  },
                })
              }
            >
              {SWAP_PROMPT_MODES.map((m) => (
                <option key={m} value={m}>
                  {MODE_LABEL[m]}
                </option>
              ))}
            </select>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={50}
              aria-label={`${KIND_LABEL[kind]} threshold`}
              className={`${inputClass} !mt-0`}
              value={s.swap_prompts[kind].threshold}
              onChange={(e) =>
                set('swap_prompts', {
                  ...s.swap_prompts,
                  [kind]: { ...s.swap_prompts[kind], threshold: Number(e.target.value) },
                })
              }
            />
          </fieldset>
        ))}
      </Section>

      <Section title="Purpose tags">
        <ul className="flex flex-wrap gap-2" aria-label="Purpose tags">
          {s.purpose_tags.map((t) => (
            <li
              key={t}
              className="flex items-center gap-1 rounded-full bg-slate-100 py-1 pr-1 pl-3 text-sm dark:bg-slate-700"
            >
              {t}
              <button
                type="button"
                aria-label={`Remove ${t}`}
                className="flex size-7 items-center justify-center rounded-full text-slate-500 active:bg-slate-200 dark:active:bg-slate-600"
                onClick={() =>
                  set(
                    'purpose_tags',
                    s.purpose_tags.filter((x) => x !== t),
                  )
                }
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <input
            aria-label="New purpose tag"
            placeholder="New tag"
            className={`${inputClass} !mt-0`}
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addTag();
              }
            }}
          />
          <Button variant="secondary" className="!w-24" onClick={addTag}>
            Add
          </Button>
        </div>
      </Section>

      <Section title="Photos">
        <label className="block text-sm font-medium">
          Largest photo edge
          <select
            className={inputClass}
            value={s.photo_max_edge}
            onChange={(e) => set('photo_max_edge', Number(e.target.value))}
          >
            {[...new Set([...PHOTO_SIZES, s.photo_max_edge])]
              .sort((a, b) => a - b)
              .map((px) => (
                <option key={px} value={px}>
                  {px} px
                </option>
              ))}
          </select>
        </label>
      </Section>

      <div
        className={
          dirty ? 'sticky bottom-0 -mx-4 bg-slate-50/95 px-4 py-2 dark:bg-slate-900/95' : ''
        }
      >
        <Button type="submit" disabled={!online || !dirty || save.isPending}>
          {save.isPending ? 'Saving…' : dirty ? 'Save settings' : 'Saved'}
        </Button>
        {!online && <p className="mt-1 text-xs text-slate-500">Saving needs a connection.</p>}
        <ErrorText>{save.error ? errorText(save.error) : null}</ErrorText>
      </div>
    </form>
  );
}
