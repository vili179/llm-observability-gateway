import { z } from 'zod';
import { ProviderError, classifyHttpStatus } from '../errors.ts';
import type { GenerateOptions, Provider, ProviderResult, TokenUsage } from '../types.ts';
import { postJson } from './httpJson.ts';
import type { FetchLike } from './httpJson.ts';

interface OpenAiUsage {
  prompt_tokens: number;
  completion_tokens: number;
}

/**
 * Unknown usage is null rather than zero: a zero would silently understate cost.
 * completion_tokens already includes reasoning tokens, so they are not added again.
 */
export function toTokenUsage(usage: OpenAiUsage | null | undefined): TokenUsage | null {
  if (!usage) return null;
  return { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
}

export interface OpenAiCompatibleConfig {
  name: string;
  /** Includes the version prefix, e.g. https://api.groq.com/openai/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  /** Merged last, so a provider can override any default request field. */
  extraBody?: Record<string, unknown>;
  fetchImpl?: FetchLike;
}

const upstreamErrorSchema = z.object({
  code: z.union([z.number(), z.string()]).nullish(),
  message: z.string().nullish(),
});

// Only the fields we read. A stricter schema would break on harmless provider changes.
const chatResponseSchema = z.object({
  error: upstreamErrorSchema.nullish(),
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullish() }).nullish(),
        finish_reason: z.string().nullish(),
        error: upstreamErrorSchema.nullish(),
      }),
    )
    .nullish(),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).nullish(),
});

/** With one of these, an empty answer comes from the prompt or our token limit, not from an outage. */
const PROMPT_FINISH_REASONS: ReadonlySet<string> = new Set(['length', 'content_filter']);

/** OpenRouter puts the upstream's HTTP status in `code`. Other dialects may put a word there. */
function toUpstreamError({ code, message }: z.infer<typeof upstreamErrorSchema>): ProviderError {
  const status = Number(code);
  const isHttpError = Number.isInteger(status) && status >= 400 && status <= 599;
  const detail = message ?? 'error object in a 200 body';
  return isHttpError
    ? new ProviderError(classifyHttpStatus(status), `upstream error ${status}: ${detail}`, 200)
    : new ProviderError('invalid_response', detail, 200);
}

/** Adapter for any API that speaks the OpenAI chat completions dialect, e.g. Groq and OpenRouter. */
export class OpenAiCompatibleProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly #config: OpenAiCompatibleConfig;

  constructor(config: OpenAiCompatibleConfig) {
    this.name = config.name;
    this.model = config.model;
    this.#config = config;
  }

  async generate(prompt: string, options: GenerateOptions): Promise<ProviderResult> {
    const { apiKey, baseUrl, extraBody, extraHeaders, fetchImpl = fetch } = this.#config;
    const raw = await postJson(
      fetchImpl,
      `${baseUrl}/chat/completions`,
      { authorization: `Bearer ${apiKey}`, ...extraHeaders },
      {
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        max_completion_tokens: options.maxOutputTokens,
        temperature: 0,
        ...extraBody,
      },
      options.signal,
    );

    const parsed = chatResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProviderError('invalid_response', 'unexpected response shape', 200);
    }

    const { choices, error, usage } = parsed.data;
    // A gateway can answer 200 and still report an upstream failure in the body.
    if (error) throw toUpstreamError(error);

    const choice = choices?.[0];
    // The upstream failed half way. Half an answer must not pass for a whole one.
    if (choice?.error || choice?.finish_reason === 'error') throw toUpstreamError(choice.error ?? {});

    const text = choice?.message?.content ?? '';
    // finish_reason explains the gap: "length" means reasoning used up the whole token budget.
    const reason = choice?.finish_reason ?? 'unknown';
    if (text.trim() === '') {
      throw new ProviderError('invalid_response', `empty content (finish_reason: ${reason})`, 200, {
        causedByPrompt: PROMPT_FINISH_REASONS.has(reason),
      });
    }

    return { text, model: this.model, usage: toTokenUsage(usage), finishReason: choice?.finish_reason ?? null };
  }
}
