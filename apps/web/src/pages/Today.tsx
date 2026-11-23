import {
  RATING_LABELS,
  isLocked,
  type BlockKind,
  type LogSet,
  type PlanSession,
  type PlanSlot,
  type Prefill,
  type SlotLog,
  type SwapPrompt,
  type TodayBlock,
  type TodayItem,
} from '@replan/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Card } from '../components/ui';
import {
  BLOCKS_KEY,
  BLOCK_KIND_LABELS,
  answerSwapPrompt,
  errorText,
  formatDate,
  resumeBlock,
} from '../lib/blocks';
import { discard, entryLabel, onSynced, useOutbox, type OutboxEntry } from '../lib/offline';
import { TODAY_KEY, fetchToday, isGap, mergeLogs, saveLog, type LogTarget } from '../lib/today';
import { useOnline } from '../lib/useOnline';
import { METRICS_KEY, listMetrics } from '../lib/metrics';
import { MetricEntrySheet } from './metrics/MetricEntrySheet';
import { ExtraSheet } from './today/ExtraSheet';
import { LogSheet } from './today/LogSheet';
import { SwapSheet } from './today/SwapSheet';
import { ReplanButton } from './replan/ReplanButton';

type SheetState =
  | {
      type: 'log';
      kind: BlockKind;
      title: string;
      target: LogTarget;
      status: 'done' | 'swapped';
      item: TodayItem | null;
      prefill: Prefill | undefined;
      previous: SlotLog | null;
    }
  | { type: 'swap'; kind: BlockKind; title: string; target: LogTarget & { slotKey: string } }
  | { type: 'extra'; kind: BlockKind; blockId: string };

const STATUS_TEXT: Record<string, string> = {
  done: 'Done',
  swapped: 'Swapped',
  skipped_intentional: 'Skipped',
  missed: 'Missed',
  late_logged: 'Late',
  paused: 'Paused',
};

/** "3 sets · 120 kg × 10" style summary of a log. */
function summary(log: SlotLog, item: TodayItem | undefined): string {
  if (log.status === 'skipped_intentional') return 'Skipped on purpose';
  if (log.detailLevel === 'sets_only') return `${log.payload.set_count ?? 0} sets`;
  const sets = log.payload.sets;
  const parts: string[] = [];
  if (sets.length) {
    const top = sets.filter((s) => s.set_type !== 'warmup').at(-1) ?? sets.at(-1)!;
    parts.push(`${sets.length} ${sets.length === 1 ? 'set' : 'sets'}`);
    parts.push(setText(top, item));
  }
  if (log.payload.text) parts.push(log.payload.text);
  if (log.payload.notes) parts.push(log.payload.notes);
  return parts.join(' · ');
}

function setText(s: LogSet, item: TodayItem | undefined): string {
  const bits: string[] = [];
  if (s.weight_kg != null) bits.push(`${s.weight_kg} kg`);
  if (s.reps != null) bits.push(`${s.reps}${item?.perSide ? '/side' : ''}`);
  if (s.duration_s != null) bits.push(`${s.duration_s} s`);
  if (s.distance_m != null) bits.push(`${s.distance_m} m`);
  return bits.join(' × ');
}

const CHIP_CLASS: Record<string, string> = {
  skipped_intentional: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
  missed: 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200',
  paused: 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100',
  late_logged: 'bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-100',
};
const DONE_CHIP = 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200';

const tapClass =
  'min-h-10 rounded-lg bg-slate-200 px-3 text-sm font-medium active:bg-slate-300 dark:bg-slate-700 dark:active:bg-slate-600';

function SlotRow({
  kb,
  session,
  slot,
  log,
  pending,
  date,
  today,
  locked,
  open,
}: {
  kb: TodayBlock;
  session: PlanSession;
  slot: PlanSlot;
  log: SlotLog | undefined;
  pending: boolean;
  date: string;
  today: string;
  locked: boolean;
  open: (s: SheetState) => void;
}) {
  const block = kb.block!;
  const planned = slot.item_id ? kb.items[slot.item_id] : undefined;
  // A missed or paused row still leaves the slot open for a late log (SPEC §5.4, §5.5).
  const gap = isGap(log) ? log : null;
  const real = gap ? undefined : log;
  const target: LogTarget & { slotKey: string } = {
    blockId: block.id,
    date,
    sessionKey: session.key,
    slotKey: slot.key,
    plannedItemId: slot.item_id,
    replaces: gap,
    today,
  };
  const label = `${session.name} ${slot.label}`;
  const actual = real?.actualItemId ? kb.items[real.actualItemId] : undefined;
  const swappedIn = !!actual && real?.actualItemId !== real?.plannedItemId;
  const prefill = slot.item_id ? kb.prefill[slot.item_id] : undefined;

  const done = async () => {
    if (kb.kind === 'workout') {
      // One tap logs last time's sets: tapping Done is the confirmation (SPEC §5.6).
      if (planned && prefill?.sets.length) {
        await saveLog(target, {
          status: 'done',
          actualItemId: planned.id,
          payload: { sets: prefill.sets },
        });
        return;
      }
      open({
        type: 'log',
        kind: kb.kind,
        title: planned?.name ?? slot.label,
        target,
        status: 'done',
        item: planned ?? null,
        prefill,
        previous: null,
      });
      return;
    }
    await saveLog(target, { status: 'done', actualItemId: slot.item_id, payload: {} });
  };
  const skip = () =>
    saveLog(target, { status: 'skipped_intentional', actualItemId: null, payload: {} });
  const logIt = () =>
    open({
      type: 'log',
      kind: kb.kind,
      title: actual?.name ?? planned?.name ?? slot.label,
      target,
      status: swappedIn ? 'swapped' : 'done',
      item: actual ?? planned ?? null,
      prefill: real?.actualItemId ? (kb.prefill[real.actualItemId] ?? prefill) : prefill,
      previous: real && real.status !== 'skipped_intentional' ? real : null,
    });

  return (
    <li className="py-3" aria-label={label}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-slate-500 dark:text-slate-400">{slot.label}</p>
          <p className="font-medium">
            {swappedIn ? (
              <>
                {actual.name}{' '}
                <span className="text-xs font-normal text-slate-500 line-through">
                  {planned?.name}
                </span>
              </>
            ) : (
              (planned?.name ?? slot.guidance ?? slot.label)
            )}
          </p>
          {planned && slot.guidance && (
            <p className="text-sm text-slate-600 italic dark:text-slate-300">{slot.guidance}</p>
          )}
          {(slot.moved_from ?? session.moved_from) && (
            <p className="text-xs text-sky-700 dark:text-sky-300">
              Moved from {formatDate((slot.moved_from ?? session.moved_from)!)}
            </p>
          )}
          {real?.aiEstimate && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400" data-testid="estimate">
              Estimate: {RATING_LABELS[real.aiEstimate.rating]}, {real.aiEstimate.kcal_low}–
              {real.aiEstimate.kcal_high} kcal
            </p>
          )}
          {real && (
            <p className="mt-0.5 truncate text-sm text-slate-500 dark:text-slate-400">
              {summary(real, actual)}
            </p>
          )}
        </div>
        {log && (
          <span
            data-testid="slot-status"
            className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${
              CHIP_CLASS[log.status] ?? DONE_CHIP
            }`}
          >
            {STATUS_TEXT[log.status]}
            {pending ? ' · not synced' : ''}
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {real ? (
          <button type="button" className={tapClass} onClick={logIt}>
            {real.status === 'skipped_intentional' ? 'Log anyway' : 'Edit'}
          </button>
        ) : locked ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Locked: too late to log this day.
          </p>
        ) : (
          <>
            <button type="button" className={tapClass} onClick={() => void done()}>
              Done
            </button>
            <button
              type="button"
              className={tapClass}
              onClick={() =>
                open({
                  type: 'swap',
                  kind: kb.kind,
                  title: `Swap ${planned?.name ?? slot.label}`,
                  target,
                })
              }
            >
              Swap
            </button>
            <button type="button" className={tapClass} onClick={() => void skip()}>
              Skip on purpose
            </button>
            <button type="button" className={tapClass} onClick={logIt}>
              Log
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function KindCard({
  kb,
  date,
  today,
  outbox,
  open,
}: {
  kb: TodayBlock;
  date: string;
  today: string;
  outbox: OutboxEntry[];
  open: (s: SheetState) => void;
}) {
  const title = BLOCK_KIND_LABELS[kb.kind];
  if (!kb.block) {
    return (
      <Card>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">No active plan</p>
        <Link
          to="/blocks"
          className="mt-3 inline-flex min-h-10 items-center rounded-lg bg-slate-200 px-3 text-sm font-medium dark:bg-slate-700"
        >
          Activate or queue a block
        </Link>
      </Card>
    );
  }
  const block = kb.block;
  const { logs, pending } = mergeLogs(kb.logs, outbox, block.id, date);
  const bySlot = new Map(
    logs.filter((l) => l.slotKey).map((l) => [`${l.sessionKey}|${l.slotKey}`, l]),
  );
  const extras = logs.filter((l) => l.slotKey === null);
  const notStarted = block.startDate !== null && block.startDate > date;
  const locked = date < today && isLocked(date, block.lockThrough);
  const open_ = (s: PlanSlot, sessionKey: string) => {
    const l = bySlot.get(`${sessionKey}|${s.key}`);
    return !l || isGap(l);
  };

  const fill = async (session: PlanSession) => {
    const todo = session.slots.filter(
      (s) => s.item_id && open_(s, session.key) && kb.prefill[s.item_id],
    );
    const usable = todo.filter((s) => {
      const p = kb.prefill[s.item_id!]!;
      return p.sets.length > 0 || p.setsOnly;
    });
    if (!usable.length) {
      window.alert('Nothing to fill: these exercises have no earlier logs.');
      return;
    }
    if (
      !window.confirm(
        `Log ${usable.length} ${usable.length === 1 ? 'exercise' : 'exercises'} with last time’s values?`,
      )
    )
      return;
    for (const s of usable) {
      const p = kb.prefill[s.item_id!]!;
      await saveLog(
        {
          blockId: block.id,
          date,
          sessionKey: session.key,
          slotKey: s.key,
          plannedItemId: s.item_id,
          replaces: bySlot.get(`${session.key}|${s.key}`) ?? null,
          today,
        },
        p.sets.length
          ? { status: 'done', actualItemId: s.item_id, payload: { sets: p.sets } }
          : {
              status: 'done',
              actualItemId: s.item_id,
              detailLevel: 'sets_only',
              payload: { set_count: p.setsOnly!.setCount },
            },
      );
    }
  };

  return (
    <Card>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <Link
          to={`/blocks/${block.id}`}
          className="truncate text-sm text-sky-600 dark:text-sky-400"
        >
          {block.name}
        </Link>
      </div>
      <PauseBanner kb={kb} date={date} today={today} />
      {locked && (
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Locked: late logs end on {formatDate(block.lockThrough!)}. Logged days can still be
          corrected.
        </p>
      )}
      {notStarted && block.startDate && (
        <p className="mt-1 text-sm text-slate-500">Starts {formatDate(block.startDate)}.</p>
      )}
      {kb.plan && kb.plan.sessions.length === 0 && (
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Rest day.</p>
      )}
      {kb.plan?.sessions.map((session) => (
        <div key={session.key} className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">{session.name}</h3>
            {kb.kind === 'workout' && !locked && (
              <button
                type="button"
                className="min-h-10 text-sm font-medium text-sky-600 dark:text-sky-400"
                onClick={() => void fill(session)}
              >
                Fill session
              </button>
            )}
          </div>
          <ul className="divide-y divide-slate-200 dark:divide-slate-700">
            {session.slots.map((slot) => {
              const log = bySlot.get(`${session.key}|${slot.key}`);
              return (
                <SlotRow
                  key={slot.key}
                  kb={kb}
                  session={session}
                  slot={slot}
                  log={log}
                  pending={!!log && pending.has(log.id)}
                  date={date}
                  today={today}
                  locked={locked}
                  open={open}
                />
              );
            })}
          </ul>
        </div>
      ))}
      {extras.length > 0 && (
        <ul aria-label={`${title} extra sessions`} className="mt-3 space-y-1 text-sm">
          {extras.map((l) => (
            <li key={l.id}>
              <span className="font-medium">{l.extraSessionName}</span>
              {l.actualItemId && kb.items[l.actualItemId]
                ? ` · ${kb.items[l.actualItemId]!.name}`
                : ''}
              {summary(l, l.actualItemId ? kb.items[l.actualItemId] : undefined)
                ? ` · ${summary(l, l.actualItemId ? kb.items[l.actualItemId] : undefined)}`
                : ''}
              {pending.has(l.id) ? ' · not synced' : ''}
            </li>
          ))}
        </ul>
      )}
      {block.status === 'active' && !notStarted && !locked && (
        <button
          type="button"
          className="mt-3 min-h-10 text-sm font-medium text-sky-600 dark:text-sky-400"
          onClick={() => open({ type: 'extra', kind: kb.kind, blockId: block.id })}
        >
          + Extra session
        </button>
      )}
    </Card>
  );
}

/** The block's pause, current or coming, with Resume (SPEC §5.10). */
function PauseBanner({ kb, date, today }: { kb: TodayBlock; date: string; today: string }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const block = kb.block!;
  const pause = block.pause;
  if (!kb.paused && !pause) return null;
  const resume = async (extend: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await resumeBlock(block.id, extend);
      await Promise.all([
        qc.invalidateQueries({ queryKey: TODAY_KEY }),
        qc.invalidateQueries({ queryKey: BLOCKS_KEY }),
      ]);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const text =
    pause && pause.startDate > today
      ? `Pause from ${formatDate(pause.startDate)}${pause.endDate ? ` to ${formatDate(pause.endDate)}` : ''}.`
      : kb.paused && date !== today
        ? 'Paused on this day.'
        : `Paused${pause?.endDate ? ` until ${formatDate(pause.endDate)}` : ''}.`;
  return (
    <div
      role="status"
      aria-label={`${BLOCK_KIND_LABELS[kb.kind]} pause`}
      className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      <p>
        {text}
        {pause?.reason ? ` ${pause.reason}` : ''}
      </p>
      {pause && date === today && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={tapClass}
            disabled={busy}
            onClick={() => void resume(false)}
          >
            {pause.startDate > today ? 'Cancel pause' : 'Resume'}
          </button>
          {block.endDate && pause.startDate <= today && (
            <button
              type="button"
              className={tapClass}
              disabled={busy}
              onClick={() => void resume(true)}
            >
              Resume and push end back
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-1 text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}

/** The default-change prompt (SPEC §5.9): make a swap the slot's default from tomorrow? */
function PromptCard({ prompt }: { prompt: SwapPrompt }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = async (response: 'yes' | 'not_now' | 'never') => {
    setBusy(true);
    setError(null);
    try {
      await answerSwapPrompt(prompt.id, response);
      await Promise.all([
        qc.invalidateQueries({ queryKey: TODAY_KEY }),
        qc.invalidateQueries({ queryKey: BLOCKS_KEY }),
      ]);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const times = `${prompt.count} ${prompt.count === 1 ? 'time' : 'times'}${prompt.trigger === 'consecutive' ? ' in a row' : ''}`;
  return (
    <div
      role="group"
      aria-label="Change the default?"
      className="mt-3 rounded-lg bg-violet-50 px-3 py-2 text-sm text-violet-950 dark:bg-violet-950 dark:text-violet-100"
    >
      <p>
        You picked <span className="font-medium">{prompt.itemName}</span>
        {prompt.plannedName ? ` over ${prompt.plannedName}` : ''} for {prompt.slotLabel} in{' '}
        {prompt.blockName} {times}. Make it the default from tomorrow?
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={tapClass}
          disabled={busy}
          onClick={() => void answer('yes')}
        >
          Yes
        </button>
        <button
          type="button"
          className={tapClass}
          disabled={busy}
          onClick={() => void answer('not_now')}
        >
          Not now
        </button>
        <button
          type="button"
          className={tapClass}
          disabled={busy}
          onClick={() => void answer('never')}
        >
          Never for this slot
        </button>
      </div>
      {error && <p className="mt-1 text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}

/** Today (SPEC §6): one card per kind with the day's sessions and slots. */
export function Today() {
  const [params, setParams] = useSearchParams();
  const date = params.get('date');
  const online = useOnline();
  const outbox = useOutbox();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [metricSheet, setMetricSheet] = useState(false);
  const metrics = useQuery({ queryKey: METRICS_KEY, queryFn: listMetrics, retry: false });

  const today = useQuery({
    queryKey: [...TODAY_KEY, date ?? 'current'],
    queryFn: () => fetchToday(date),
    retry: false,
  });
  useEffect(() => onSynced(() => void qc.invalidateQueries({ queryKey: TODAY_KEY })), [qc]);

  const waiting = outbox.filter((e) => !e.error).length;
  const refused = outbox.filter((e) => e.error);
  const data = today.data;
  const shownDate = data?.date ?? date;

  return (
    <section className="py-6">
      <div className="flex items-end justify-between gap-2">
        <div>
          <p className="text-sm text-slate-500 dark:text-slate-400" data-testid="today-date">
            {shownDate
              ? new Date(`${shownDate}T12:00:00`).toLocaleDateString('en-GB', {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                })
              : ' '}
          </p>
          <h1 className="mt-1 text-2xl font-semibold">
            {data && data.date !== data.today ? 'Backfill' : 'Today'}
          </h1>
        </div>
        <label className="text-sm">
          <span className="sr-only">Date</span>
          <input
            type="date"
            aria-label="Date"
            className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-900"
            max={data?.today}
            value={shownDate ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              setParams(v && v !== data?.today ? { date: v } : {});
            }}
          />
        </label>
      </div>

      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400" data-testid="sync-status">
        {waiting > 0
          ? `${waiting} ${waiting === 1 ? 'change' : 'changes'} waiting to sync${online ? '…' : ' (offline)'}`
          : online
            ? 'All changes synced'
            : 'Offline: changes will sync later'}
      </p>
      {(!data || data.date === data.today) && <ReplanButton />}
      {refused.map((e) => (
        <div
          key={e.id}
          role="alert"
          className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200"
        >
          <span>
            Not saved ({entryLabel(e)}): {e.error}
          </span>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => void discard(e.id)}
          >
            Dismiss
          </button>
        </div>
      ))}

      {data?.endingSoon.map((b) => (
        <p
          key={b.blockId}
          role="status"
          className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:bg-sky-950 dark:text-sky-100"
        >
          <Link to={`/blocks/${b.blockId}`} className="font-medium underline">
            {b.name}
          </Link>{' '}
          {b.daysLeft === 0
            ? 'ends today'
            : `ends in ${b.daysLeft} ${b.daysLeft === 1 ? 'day' : 'days'}`}{' '}
          ({formatDate(b.endDate)}). Queue the next block?
        </p>
      ))}

      {data?.prompts.map((p) => (
        <PromptCard key={p.id} prompt={p} />
      ))}

      {!!metrics.data?.some((m) => !m.archivedAt) && (
        <button
          type="button"
          className="mt-3 min-h-10 rounded-lg bg-slate-200 px-3 text-sm font-medium dark:bg-slate-700"
          onClick={() => setMetricSheet(true)}
        >
          Log metric
        </button>
      )}

      {today.isPending && <p className="mt-6 text-sm text-slate-500">Loading…</p>}
      {today.isError && (
        <p role="alert" className="mt-6 text-sm text-red-600 dark:text-red-400">
          {online
            ? errorText(today.error)
            : 'Offline, and this day was never opened on this device.'}
        </p>
      )}
      {data && (
        <div className="mt-4 space-y-4">
          {data.kinds.map((kb) => (
            <section key={kb.kind} aria-label={BLOCK_KIND_LABELS[kb.kind]}>
              <KindCard
                kb={kb}
                date={data.date}
                today={data.today}
                outbox={outbox}
                open={setSheet}
              />
            </section>
          ))}
        </div>
      )}

      {sheet?.type === 'log' && (
        <LogSheet
          kind={sheet.kind}
          title={sheet.title}
          target={sheet.target}
          status={sheet.status}
          item={sheet.item}
          prefill={sheet.prefill}
          previous={sheet.previous}
          staples={data?.kinds.find((k) => k.kind === 'diet')?.staples ?? []}
          blockName={data?.kinds.find((k) => k.block?.id === sheet.target.blockId)?.block?.name}
          onClose={() => setSheet(null)}
        />
      )}
      {metricSheet && (
        <MetricEntrySheet metrics={metrics.data ?? []} onClose={() => setMetricSheet(false)} />
      )}
      {sheet?.type === 'swap' && (
        <SwapSheet
          title={sheet.title}
          target={sheet.target}
          onClose={() => setSheet(null)}
          onPick={(option, item, prefill) => {
            if (sheet.kind === 'skincare') {
              void saveLog(sheet.target, {
                status: 'swapped',
                actualItemId: option.id,
                payload: {},
              });
              setSheet(null);
              return;
            }
            setSheet({
              type: 'log',
              kind: sheet.kind,
              title: option.name,
              target: sheet.target,
              status: 'swapped',
              item,
              prefill,
              previous: null,
            });
          }}
        />
      )}
      {sheet?.type === 'extra' && (
        <ExtraSheet
          kind={sheet.kind}
          blockId={sheet.blockId}
          date={data?.date ?? ''}
          staples={data?.kinds.find((k) => k.kind === 'diet')?.staples ?? []}
          onClose={() => setSheet(null)}
        />
      )}
    </section>
  );
}
