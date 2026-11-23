import type {
  BlockKind,
  LogSet,
  PlanSession,
  PlanSlot,
  Prefill,
  SlotLog,
  TodayBlock,
  TodayItem,
} from '@replan/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Card } from '../components/ui';
import { BLOCK_KIND_LABELS, errorText, formatDate } from '../lib/blocks';
import { discard, onSynced, useOutbox, type OutboxEntry } from '../lib/offline';
import { TODAY_KEY, fetchToday, mergeLogs, saveLog, type LogTarget } from '../lib/today';
import { useOnline } from '../lib/useOnline';
import { ExtraSheet } from './today/ExtraSheet';
import { LogSheet } from './today/LogSheet';
import { SwapSheet } from './today/SwapSheet';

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

const tapClass =
  'min-h-10 rounded-lg bg-slate-200 px-3 text-sm font-medium active:bg-slate-300 dark:bg-slate-700 dark:active:bg-slate-600';

function SlotRow({
  kb,
  session,
  slot,
  log,
  pending,
  date,
  open,
}: {
  kb: TodayBlock;
  session: PlanSession;
  slot: PlanSlot;
  log: SlotLog | undefined;
  pending: boolean;
  date: string;
  open: (s: SheetState) => void;
}) {
  const block = kb.block!;
  const planned = slot.item_id ? kb.items[slot.item_id] : undefined;
  const target: LogTarget & { slotKey: string } = {
    blockId: block.id,
    date,
    sessionKey: session.key,
    slotKey: slot.key,
    plannedItemId: slot.item_id,
  };
  const label = `${session.name} ${slot.label}`;
  const actual = log?.actualItemId ? kb.items[log.actualItemId] : undefined;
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
      status: log?.status === 'swapped' ? 'swapped' : 'done',
      item: actual ?? planned ?? null,
      prefill: log?.actualItemId ? (kb.prefill[log.actualItemId] ?? prefill) : prefill,
      previous: log && log.status !== 'skipped_intentional' ? log : null,
    });

  return (
    <li className="py-3" aria-label={label}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-slate-500 dark:text-slate-400">{slot.label}</p>
          <p className="font-medium">
            {log?.status === 'swapped' && actual ? (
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
          {log && (
            <p className="mt-0.5 truncate text-sm text-slate-500 dark:text-slate-400">
              {summary(log, actual)}
            </p>
          )}
        </div>
        {log && (
          <span
            data-testid="slot-status"
            className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${
              log.status === 'skipped_intentional'
                ? 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
            }`}
          >
            {STATUS_TEXT[log.status]}
            {pending ? ' · not synced' : ''}
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {log ? (
          <button type="button" className={tapClass} onClick={logIt}>
            {log.status === 'skipped_intentional' ? 'Log anyway' : 'Edit'}
          </button>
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
  outbox,
  open,
}: {
  kb: TodayBlock;
  date: string;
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

  const fill = async (session: PlanSession) => {
    const todo = session.slots.filter(
      (s) => s.item_id && !bySlot.has(`${session.key}|${s.key}`) && kb.prefill[s.item_id],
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
            {kb.kind === 'workout' && (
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
      {block.status === 'active' && !notStarted && (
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

/** Today (SPEC §6): one card per kind with the day's sessions and slots. */
export function Today() {
  const [params, setParams] = useSearchParams();
  const date = params.get('date');
  const online = useOnline();
  const outbox = useOutbox();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<SheetState | null>(null);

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
      {refused.map((e) => (
        <div
          key={e.id}
          role="alert"
          className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200"
        >
          <span>
            Not saved ({e.preview.date}): {e.error}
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
              <KindCard kb={kb} date={data.date} outbox={outbox} open={setSheet} />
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
          onClose={() => setSheet(null)}
        />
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
