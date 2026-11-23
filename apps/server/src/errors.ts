import type { z } from 'zod';

/** One validation problem: a dotted field path and a message. */
export interface Issue {
  path: string;
  message: string;
}

/** An expected API failure, sent as `{ error: code, issues? }` with `statusCode`. */
export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly issues?: Issue[],
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export function zodIssues(err: z.ZodError, prefix = ''): Issue[] {
  return err.issues.map((i) => ({
    path: [prefix, ...i.path.map(String)].filter((p) => p !== '').join('.'),
    message: i.message,
  }));
}

/** Validates a request body or query; 400 `bad_request` with field paths on failure. */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw new ApiError(400, 'bad_request', zodIssues(result.error));
  return result.data;
}
