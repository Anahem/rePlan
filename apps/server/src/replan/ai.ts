import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { aiResponseSchema } from '@replan/shared';
import { DEFAULT_AI_MODEL, type Config } from '../config.js';

/** What the Replan service sends to the AI. */
export interface ReplanAiInput {
  system: string;
  /** The JSON payload (SPEC §7), sent as text. */
  payload: unknown;
  /** Meal photos, already resized and stripped of metadata. */
  images: { mediaType: 'image/jpeg'; data: string }[];
}

export interface ReplanAiResult {
  /** The reply as JSON text; parsed and validated by the caller. */
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * The AI behind Replan (SPEC §7). The app uses Anthropic; tests inject a mock
 * through `AppDeps.replanAi`. A thrown error marks the request failed.
 */
export interface ReplanAi {
  readonly model: string;
  propose(input: ReplanAiInput): Promise<ReplanAiResult>;
}

/** Thrown for replies that came back but can't be used. Tokens still count. */
export class AiReplyError extends Error {
  constructor(
    message: string,
    readonly usage: { inputTokens: number; outputTokens: number },
  ) {
    super(message);
    this.name = 'AiReplyError';
  }
}

/** The Anthropic Messages API with a structured output in the SPEC §7 schema. */
export function anthropicAi(
  config: Pick<Config, 'ANTHROPIC_API_KEY' | 'AI_MODEL'>,
): ReplanAi | null {
  if (!config.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, maxRetries: 2 });
  const model = config.AI_MODEL ?? DEFAULT_AI_MODEL;
  return {
    model,
    async propose({ system, payload, images }) {
      const stream = client.messages.stream({
        model,
        max_tokens: 16000,
        system,
        messages: [
          {
            role: 'user',
            content: [
              ...images.map((img) => ({
                type: 'image' as const,
                source: { type: 'base64' as const, media_type: img.mediaType, data: img.data },
              })),
              { type: 'text' as const, text: JSON.stringify(payload) },
            ],
          },
        ],
        output_config: { format: zodOutputFormat(aiResponseSchema) },
      });
      const msg = await stream.finalMessage();
      const usage = {
        inputTokens: msg.usage.input_tokens,
        outputTokens: msg.usage.output_tokens,
      };
      if (msg.stop_reason === 'refusal') throw new AiReplyError('The AI declined', usage);
      if (msg.stop_reason === 'max_tokens') throw new AiReplyError('The reply was cut off', usage);
      const text = msg.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
      return { text, model: msg.model ?? model, ...usage };
    },
  };
}

/** A scripted AI for tests: returns each reply in turn (a function sees the input). */
export function mockAi(
  replies: (string | object | Error | ((input: ReplanAiInput) => string | object))[],
): ReplanAi & { calls: ReplanAiInput[] } {
  const calls: ReplanAiInput[] = [];
  return {
    model: 'mock-model',
    calls,
    async propose(input) {
      calls.push(input);
      let next = replies.length > 1 ? replies.shift()! : replies[0];
      if (typeof next === 'function') next = next(input);
      if (next instanceof Error) throw next;
      if (next === undefined) throw new Error('No mock reply');
      return {
        text: typeof next === 'string' ? next : JSON.stringify(next),
        model: 'mock-model',
        inputTokens: 1000,
        outputTokens: 500,
      };
    },
  };
}

interface PayloadShape {
  today: string;
  blocks: {
    block_id: string;
    day_plans: {
      date: string;
      sessions: { session_key: string; slots: { slot_key: string; item: string | null }[] }[];
    }[];
    allowed_alternatives: Record<string, string[]>;
    meals_to_estimate?: { log_id: string }[];
  }[];
}

/**
 * A stand-in AI for development and end-to-end tests (`AI_MOCK=1`, refused in
 * production): swaps the first slot after today that has another allowed item,
 * and rates every listed meal "partly", 400–600 kcal.
 */
export function devMockAi(): ReplanAi {
  return {
    model: 'dev-mock',
    async propose({ payload }) {
      const p = payload as PayloadShape;
      const blocks = p.blocks.map((b) => {
        const changes = [];
        outer: for (const day of b.day_plans.filter((d) => d.date > p.today)) {
          for (const s of day.sessions) {
            for (const slot of s.slots) {
              const alt = (b.allowed_alternatives[`${s.session_key}/${slot.slot_key}`] ?? []).find(
                (n) => n !== slot.item,
              );
              if (alt && slot.item) {
                changes.push({
                  change_id: 'c1',
                  type: 'swap',
                  date: day.date,
                  session_key: s.session_key,
                  slot_key: slot.slot_key,
                  to_date: null,
                  to_item: alt,
                  to_guidance: null,
                  reason: 'Mock swap for testing.',
                });
                break outer;
              }
            }
          }
        }
        return {
          block_id: b.block_id,
          summary: changes.length ? 'Mock: one swap.' : 'Mock: nothing to change.',
          changes,
        };
      });
      const diet_estimates = p.blocks.flatMap((b) =>
        (b.meals_to_estimate ?? []).map((m) => ({
          log_id: m.log_id,
          rating: 'partly',
          kcal_low: 400,
          kcal_high: 600,
          note: 'Mock estimate.',
        })),
      );
      return {
        text: JSON.stringify({ blocks, diet_estimates }),
        model: 'dev-mock',
        inputTokens: 0,
        outputTokens: 0,
      };
    },
  };
}
