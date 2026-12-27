import { z } from 'zod';
import { ProviderError } from '../errors.ts';
import type { GenerateOptions, Provider, ProviderResult, TokenUsage } from '../types.ts';
import { postJson } from './httpJson.ts';
import type { FetchLike } from './httpJson.ts';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export interface GeminiConfig {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

const usageSchema = z.object({
  promptTokenCount: z.number().nullish(),
  candidatesTokenCount: z.number().nullish(),
  thoughtsTokenCount: z.number().nullish(),
});

// Only the fields we read. Blocked prompts have no candidates; truncated answers can have no parts.
const generateContentSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(z.object({ text: z.string().nullish(), thought: z.boolean().nullish() }))
              .nullish(),
          })
          .nullish(),
        finishReason: z.string().nullish(),
      }),
    )
    .nullish(),
  promptFeedback: z.object({ blockReason: z.string().nullish() }).nullish(),
  usageMetadata: usageSchema.nullish(),
});

/** With one of these, an empty answer comes from the prompt or our token limit, not from an outage. */
const PROMPT_FINISH_REASONS: ReadonlySet<string> = new Set([
  'MAX_TOKENS',
  'SAFETY',
  'RECITATION',
  'LANGUAGE',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
]);

/**
 * Gemini reports thinking tokens apart from the visible answer, while the OpenAI dialect
 * folds them into completion_tokens. Adding them here keeps outputTokens comparable.
 */
function toTokenUsage(usage: z.infer<typeof usageSchema> | null | undefined): TokenUsage | null {
  // Every prompt has tokens, so a missing prompt count means unknown, not zero.
  if (usage?.promptTokenCount == null) return null;
  return {
    inputTokens: usage.promptTokenCount,
    outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
  };
}

export class GeminiProvider implements Provider {
  readonly name = 'gemini';
  readonly model: string;
  readonly #config: GeminiConfig;

  constructor(config: GeminiConfig) {
    this.model = config.model;
    this.#config = config;
  }

  async generate(prompt: string, options: GenerateOptions): Promise<ProviderResult> {
    const { apiKey, baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch } = this.#config;
    const raw = await postJson(
      fetchImpl,
      `${baseUrl}/models/${this.model}:generateContent`,
      // Sent as a header, not ?key=, because URLs end up in proxy and access logs.
      { 'x-goog-api-key': apiKey },
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: options.maxOutputTokens, temperature: 0 },
      },
      options.signal,
    );

    const parsed = generateContentSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProviderError('invalid_response', 'unexpected response shape', 200);
    }

    const { candidates, promptFeedback, usageMetadata } = parsed.data;
    const candidate = candidates?.[0];
    const text = (candidate?.content?.parts ?? [])
      // Thought summaries are not part of the answer.
      .filter((part) => part.thought !== true)
      .map((part) => part.text ?? '')
      .join('');

    if (text.trim() === '') {
      const blockReason = promptFeedback?.blockReason;
      const reason = blockReason ?? candidate?.finishReason ?? 'unknown';
      throw new ProviderError('invalid_response', `empty content (reason: ${reason})`, 200, {
        // Any block reason is about the prompt, including OTHER.
        causedByPrompt: blockReason != null || PROMPT_FINISH_REASONS.has(reason),
      });
    }

    return {
      text,
      model: this.model,
      usage: toTokenUsage(usageMetadata),
      finishReason: candidate?.finishReason ?? null,
    };
  }
}
