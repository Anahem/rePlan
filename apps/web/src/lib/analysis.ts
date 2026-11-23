import {
  analysisResponseSchema,
  comparisonResponseSchema,
  exerciseHistoryResponseSchema,
  type AnalysisResponse,
  type ComparisonResponse,
  type ExerciseHistoryResponse,
} from '@replan/shared';
import { api } from './api';

export interface AnalysisFilters {
  from?: string;
  to?: string;
  blockId?: string;
  purposeTag?: string;
}

export const analysisKey = (f: AnalysisFilters) => ['analysis', f] as const;

export async function fetchAnalysis(f: AnalysisFilters): Promise<AnalysisResponse> {
  const p = new URLSearchParams();
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.blockId) p.set('block_id', f.blockId);
  if (f.purposeTag) p.set('purpose_tag', f.purposeTag);
  const qs = p.toString();
  return analysisResponseSchema.parse(await api(`/api/analysis${qs ? `?${qs}` : ''}`));
}

export async function fetchExerciseHistory(id: string): Promise<ExerciseHistoryResponse> {
  return exerciseHistoryResponseSchema.parse(await api(`/api/analysis/exercises/${id}`));
}

export async function fetchComparison(ids: string[]): Promise<ComparisonResponse> {
  return comparisonResponseSchema.parse(
    await api(`/api/analysis/compare?block_ids=${ids.map(encodeURIComponent).join(',')}`),
  );
}

export async function createExport(includePhotos: boolean) {
  return api<{ id: string; filename: string; bytes: number }>('/api/exports', {
    method: 'POST',
    body: { include_photos: includePhotos },
  });
}

/** Weeks (Mondays) that overlap any of the ranges. */
export function pausedWeeks(
  weeks: string[],
  ranges: { start: string; end: string }[],
): Set<string> {
  const out = new Set<string>();
  for (const w of weeks) {
    const end = new Date(`${w}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 6);
    const we = end.toISOString().slice(0, 10);
    if (ranges.some((r) => r.start <= we && r.end >= w)) out.add(w);
  }
  return out;
}
