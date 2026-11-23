import {
  pendingResponseSchema,
  proposalSchema,
  replanRequestSchema,
  type DecisionBody,
  type PendingResponse,
  type Proposal,
  type ReplanRequest,
} from '@replan/shared';
import { api } from './api';

export const PENDING_KEY = ['replan', 'pending'] as const;
export const replanKey = (id: string) => ['replan', 'request', id] as const;

export async function fetchPending(): Promise<PendingResponse> {
  return pendingResponseSchema.parse(await api('/api/replan/pending'));
}

/**
 * Sends a Replan. The server locks late logging only when it answers 202, so a
 * request that never arrives locks nothing (SPEC §7 step 3).
 */
export async function sendReplan(): Promise<string> {
  const res = await api<{ id: string }>('/api/replan', { method: 'POST', body: {} });
  return res.id;
}

export async function retryReplan(id: string): Promise<string> {
  return (await api<{ id: string }>(`/api/replan/${id}/retry`, { method: 'POST', body: {} })).id;
}

export async function fetchReplan(id: string): Promise<ReplanRequest> {
  return replanRequestSchema.parse(await api(`/api/replan/${id}`));
}

export async function decide(proposalId: string, body: DecisionBody): Promise<Proposal> {
  return proposalSchema.parse(
    await api(`/api/replan/proposals/${proposalId}/decision`, { method: 'POST', body }),
  );
}
