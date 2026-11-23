import { TZ_HEADER, healthResponseSchema, type HealthResponse } from '@replan/shared';

/** A non-2xx API response. `code` is the server's `{ error }` value. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly issues: { path: string; message: string }[] = [],
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

/** The device's IANA time zone, sent with every request for event records. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

/** JSON request to the same-origin API. The session cookie goes automatically. */
export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const headers: Record<string, string> = { [TZ_HEADER]: deviceTimeZone() };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(path, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    credentials: 'same-origin',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    let code = 'http_error';
    let issues: { path: string; message: string }[] = [];
    try {
      const data = (await res.json()) as { error?: unknown; issues?: unknown };
      if (typeof data.error === 'string') code = data.error;
      if (Array.isArray(data.issues)) issues = data.issues as typeof issues;
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, code, issues);
  }
  return (await res.json()) as T;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return healthResponseSchema.parse(await api('/api/health'));
}
