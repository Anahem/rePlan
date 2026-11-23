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
  // Development and tests only: a stand-in AI that needs no key (DECISIONS.md #75).
  AI_MOCK: z.enum(['0', '1']).optional(),
  // Override the price table below, in GBP per million tokens (both or neither).
  AI_PRICE_INPUT_GBP_PER_MTOK: z.coerce.number().nonnegative().optional(),
  AI_PRICE_OUTPUT_GBP_PER_MTOK: z.coerce.number().nonnegative().optional(),
  DEFAULT_TZ: z.string().min(1).default('Europe/London'),
  HEALTHCHECK_URL: z.url().optional(),
  // Directory of the built PWA. Defaults to apps/web/dist in the workspace.
  WEB_DIST: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

type Env = z.infer<typeof envSchema>;

/** The Replan model when `AI_MODEL` is unset (SPEC §2: a current Sonnet). */
export const DEFAULT_AI_MODEL = 'claude-sonnet-5-5';

/**
 * Price table for `cost_gbp` (SPEC §7), GBP per million tokens: the USD list
 * prices at 0.80 GBP per USD (DECISIONS.md #74).
 */
export const AI_PRICES_GBP: Record<string, { inputPerMTok: number; outputPerMTok: number }> = {
  'claude-sonnet-5-5': { inputPerMTok: 1.6, outputPerMTok: 8 },
  'claude-opus-5-5': { inputPerMTok: 3.2, outputPerMTok: 16 },
  'claude-haiku-5-5': { inputPerMTok: 0.08, outputPerMTok: 0.4 },
  'claude-fable-5-2': { inputPerMTok: 6.4, outputPerMTok: 32 },
};

/** The price for a model: the env override, the table, or the dearest entry when unknown. */
export function aiPrice(
  config: Pick<Env, 'AI_PRICE_INPUT_GBP_PER_MTOK' | 'AI_PRICE_OUTPUT_GBP_PER_MTOK'>,
  model: string,
) {
  if (
    config.AI_PRICE_INPUT_GBP_PER_MTOK !== undefined &&
    config.AI_PRICE_OUTPUT_GBP_PER_MTOK !== undefined
  ) {
    return {
      inputPerMTok: config.AI_PRICE_INPUT_GBP_PER_MTOK,
      outputPerMTok: config.AI_PRICE_OUTPUT_GBP_PER_MTOK,
    };
  }
  return (
    AI_PRICES_GBP[model] ??
    Object.values(AI_PRICES_GBP).reduce((a, b) => (b.outputPerMTok > a.outputPerMTok ? b : a))
  );
}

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

  if (
    (parsed.AI_PRICE_INPUT_GBP_PER_MTOK === undefined) !==
    (parsed.AI_PRICE_OUTPUT_GBP_PER_MTOK === undefined)
  ) {
    problems.push(
      'Set both AI_PRICE_INPUT_GBP_PER_MTOK and AI_PRICE_OUTPUT_GBP_PER_MTOK, or neither',
    );
  }

  if (production && parsed.AI_MOCK === '1') {
    problems.push('AI_MOCK is for development and tests only; remove it in production');
  }

  if (production && parsed.SETUP_TOKEN) {
    problems.push('SETUP_TOKEN is for development and tests only; remove it in production');
  }

  if (problems.length > 0) {
    throw new Error(`Invalid environment:\n${problems.map((p) => `✖ ${p}`).join('\n')}`);
  }
  return { ...parsed, ORIGIN: origin, RP_ID: rpId, SESSION_SECRET: secret };
}
