import { healthResponseSchema, type HealthResponse } from '@replan/shared';

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health', { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
  return healthResponseSchema.parse(await res.json());
}
