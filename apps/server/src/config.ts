import crypto from 'node:crypto';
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
  // Required in production (M1). Development defaults to the Vite dev server.
  ORIGIN: z.url().optional(),
  // Defaults to the hostname of ORIGIN.
  RP_ID: z.string().min(1).optional(),
  // Required in production (M1); at least 32 characters. Development generates one per start.
  SESSION_SECRET: z.string().min(1).optional(),
  // Development and tests only: fixes the first-run setup token instead of a random one.
  SETUP_TOKEN: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  AI_MODEL: z.string().min(1).optional(),
  AI_MONTHLY_CAP_GBP: z.coerce.number().nonnegative().default(5),
  DEFAULT_TZ: z.string().min(1).default('Europe/London'),
  HEALTHCHECK_URL: z.url().optional(),
  // Directory of the built PWA. Defaults to apps/web/dist in the workspace.
  WEB_DIST: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

type Env = z.infer<typeof envSchema>;

export type Config = Omit<Env, 'ORIGIN' | 'RP_ID' | 'SESSION_SECRET'> & {
  ORIGIN: string;
  RP_ID: string;
  SESSION_SECRET: string;
};

/** Origin of the Vite dev server (`pnpm dev`), the default outside production. */
export const DEV_ORIGIN = 'http://localhost:5173';

/** Parses the environment, treating empty strings as unset (as in `.env.example`). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  const parsed = result.data;
  const production = parsed.NODE_ENV === 'production';
  const problems: string[] = [];

  if (production && !parsed.ORIGIN) problems.push('ORIGIN is required in production');
  const origin = new URL(parsed.ORIGIN ?? DEV_ORIGIN).origin;
  const hostname = new URL(origin).hostname;
  const rpId = parsed.RP_ID ?? hostname;
  // WebAuthn: the RP ID must be the origin's host or a parent domain of it.
  if (hostname !== rpId && !hostname.endsWith(`.${rpId}`)) {
    problems.push(`RP_ID (${rpId}) must be the hostname of ORIGIN (${hostname}) or a parent of it`);
  }

  let secret = parsed.SESSION_SECRET;
  if (production && (!secret || secret.length < 32)) {
    problems.push('SESSION_SECRET is required in production (at least 32 characters)');
  }
  secret ??= crypto.randomBytes(32).toString('hex');

  if (production && parsed.SETUP_TOKEN) {
    problems.push('SETUP_TOKEN is for development and tests only; remove it in production');
  }

  if (problems.length > 0) {
    throw new Error(`Invalid environment:\n${problems.map((p) => `✖ ${p}`).join('\n')}`);
  }
  return { ...parsed, ORIGIN: origin, RP_ID: rpId, SESSION_SECRET: secret };
}
