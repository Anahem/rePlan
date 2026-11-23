import { z } from 'zod';

/**
 * Server environment (SPEC §2). Variables that later milestones need are optional
 * here and become required in the milestone that first uses them.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATA_DIR: z.string().min(1).default('./data'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  // 127.0.0.1 by default. The Docker image sets 0.0.0.0 inside the container and
  // compose publishes the port on the host's 127.0.0.1 only (DECISIONS.md #5).
  HOST: z.string().min(1).default('127.0.0.1'),
  ORIGIN: z.url().optional(),
  RP_ID: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  AI_MODEL: z.string().min(1).optional(),
  AI_MONTHLY_CAP_GBP: z.coerce.number().nonnegative().default(5),
  DEFAULT_TZ: z.string().min(1).default('Europe/London'),
  HEALTHCHECK_URL: z.url().optional(),
  // Directory of the built PWA. Defaults to apps/web/dist in the workspace.
  WEB_DIST: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Config = z.infer<typeof envSchema>;

/** Parses the environment, treating empty strings as unset (as in `.env.example`). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
