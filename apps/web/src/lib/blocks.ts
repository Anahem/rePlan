import {
  blockDetailSchema,
  blockSummarySchema,
  csvPreviewSchema,
  importPreviewSchema,
  type BlockDefinition,
  type BlockDefinitionInput,
  type BlockDetail,
  type BlockKind,
  type BlockSummary,
  type CsvPreview,
  type ImportFix,
  type ImportPreview,
  type PauseBody,
  type Pause,
  TZ_HEADER,
} from '@replan/shared';
import { z } from 'zod';
import { api, ApiError, deviceTimeZone } from './api';

export const BLOCKS_KEY = ['blocks'] as const;

export const BLOCK_KIND_LABELS: Record<BlockKind, string> = {
  skincare: 'Skincare',
  supplements: 'Supplements',
  cycle: 'Cycle',
};

export const REASON_LABELS: Record<string, string> = {
  build: 'Built',
  import: 'Imported',
  rerun: 'Re-run',
  edit: 'Edited',
  default_change: 'Default changed',
};

const detail = (v: unknown): BlockDetail => blockDetailSchema.parse(v) as BlockDetail;

export const listBlocks = async (): Promise<BlockSummary[]> =>
  z.array(blockSummarySchema).parse(await api('/api/blocks'));

export const getBlock = async (id: string, version?: number): Promise<BlockDetail> =>
  detail(await api(`/api/blocks/${id}${version ? `?version=${version}` : ''}`));

export const createBlock = async (
  id: string,
  definition: BlockDefinitionInput,
): Promise<BlockDetail> => detail(await api('/api/blocks', { body: { id, definition } }));

export const reviseBlock = async (
  id: string,
  definition: BlockDefinitionInput,
): Promise<BlockDetail> =>
  detail(await api(`/api/blocks/${id}/definition`, { method: 'PUT', body: { definition } }));

export const activateBlock = async (id: string, startDate?: string): Promise<BlockDetail> =>
  detail(
    await api(`/api/blocks/${id}/activate`, {
      body: startDate ? { start_date: startDate } : {},
    }),
  );

export const queueBlock = async (id: string): Promise<BlockDetail> =>
  detail(await api(`/api/blocks/${id}/queue`, { method: 'POST' }));

export const unqueueBlock = async (id: string): Promise<BlockDetail> =>
  detail(await api(`/api/blocks/${id}/queue`, { method: 'DELETE' }));

export const archiveBlock = async (id: string): Promise<BlockDetail> =>
  detail(await api(`/api/blocks/${id}/archive`, { method: 'POST' }));

export const rerunBlock = async (id: string, from: 'original' | 'latest'): Promise<BlockDetail> =>
  detail(await api(`/api/blocks/${id}/rerun`, { body: { from } }));

// Pauses and default-change prompts (SPEC §5.9, §5.10). These need a connection.

export const pauseBlock = (id: string, body: PauseBody): Promise<Pause> =>
  api(`/api/blocks/${id}/pause`, { body });

export const pauseAll = (body: PauseBody & { kinds?: BlockKind[] }): Promise<Pause[]> =>
  api('/api/pauses', { body });

export const resumeBlock = (id: string, extendEnd: boolean): Promise<Pause> =>
  api(`/api/blocks/${id}/resume`, { body: { extend_end: extendEnd } });

export const answerSwapPrompt = (
  id: string,
  response: 'yes' | 'not_now' | 'never',
): Promise<{ revisedVersion: number | null }> =>
  api(`/api/swap-prompts/${id}/answer`, { body: { response } });

/** Downloads the export (SPEC §4) through a blob so the session cookie and tz header go along. */
export async function downloadExport(id: string, version: number): Promise<string> {
  const res = await fetch(`/api/blocks/${id}/export?version=${version}`, {
    credentials: 'same-origin',
    headers: { [TZ_HEADER]: deviceTimeZone() },
  });
  if (!res.ok) throw new ApiError(res.status, 'export_failed');
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
    `block-v${version}.json`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

// ---- imports ---------------------------------------------------------------

const preview = (v: unknown): ImportPreview => importPreviewSchema.parse(v) as ImportPreview;

export const previewBlockImport = async (raw: string): Promise<ImportPreview> =>
  preview(await api('/api/imports/blocks', { body: { raw } }));

export const confirmBlockImport = async (
  importId: string,
  fixes: Record<string, ImportFix>,
): Promise<{ blockId: string }> =>
  z
    .object({ blockId: z.string() })
    .parse(await api(`/api/imports/${importId}/confirm`, { body: { fixes } }));

export const rejectImport = async (importId: string): Promise<void> => {
  await api(`/api/imports/${importId}/reject`, { method: 'POST' });
};

export const previewLibraryCsv = async (raw: string): Promise<CsvPreview> =>
  csvPreviewSchema.parse(await api('/api/imports/library', { body: { raw } }));

export const confirmLibraryCsv = async (importId: string): Promise<{ created: number }> =>
  z
    .object({ created: z.number() })
    .parse(await api(`/api/imports/${importId}/confirm`, { body: {} }));

// ---- display helpers -------------------------------------------------------

export const WEEKDAY_LABELS = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
} as const;

/** "10 weeks", "until 2027-03-01", "open-ended". */
export function durationLabel(d: BlockDefinition['duration']): string {
  if ('weeks' in d) return `${d.weeks} ${d.weeks === 1 ? 'week' : 'weeks'}`;
  if ('end_date' in d) return `until ${d.end_date}`;
  return 'open-ended';
}

/** "23 Nov 2026" from "2026-11-23". */
export function formatDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Today's local date on this device, honouring the 03:00 day end (SPEC §5.1). */
export function deviceToday(dayEndHour = 3): string {
  const d = new Date(Date.now() - dayEndHour * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const ERROR_TEXT: Record<string, string> = {
  not_found: 'Block not found.',
  archived: 'Archived blocks cannot be edited. Re-run it instead.',
  not_draft: 'Only a draft can be activated or queued.',
  active_exists: 'Another block of this kind is already active.',
  no_active_block: 'There is no active block of this kind to queue after.',
  queue_taken: 'Another draft is already queued after the active block.',
  not_started: 'A draft has not run yet, so there is nothing to re-run.',
  too_large: 'That file is too large (256 KB at most).',
  not_previewed: 'This import has already been finished or rejected.',
  unresolved_names: 'Choose what to do with every unmatched name first.',
  name_taken: 'An item with that name already exists.',
  invalid_definition: 'The block definition is not valid.',
  already_paused: 'This block already has a pause. Resume it first.',
  not_paused: 'This block is not paused.',
  not_active: 'Only an active block can be paused.',
  not_a_log: 'A missed or paused day has nothing to remove.',
  block_archived: 'This block is archived, so the day can only be corrected.',
};

/** Shown when a response no longer matches this copy of the app (stale cached code). */
export const OUT_OF_DATE = 'This copy of the app is out of date. Close it fully and open it again.';

/** A readable message for a failed block or import request. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const first = err.issues[0];
    if (err.status === 0 || err.code === 'http_error') return 'Cannot reach the server.';
    if (first && err.code !== 'invalid_definition') return first.message;
    return ERROR_TEXT[err.code] ?? `Request failed (${err.code}).`;
  }
  // A response that fails schema parsing means the server is newer than this code.
  if (err instanceof Error && err.name === 'ZodError') return OUT_OF_DATE;
  // fetch() rejects with a TypeError when the network is down.
  if (err instanceof TypeError) return 'Cannot reach the server.';
  return 'Something went wrong. Close the app fully and open it again.';
}
