import { ProviderError } from '../src/errors.ts';
import type { Attempt, GenerateOptions, Provider, ProviderResult, RequestRecord } from '../src/types.ts';

/** 'ok' answers, 'hang' settles only when its signal aborts, and an error is thrown as is. */
export type Step = 'ok' | 'hang' | ProviderError;

/** Plays one step per call and repeats the last step once the script runs out. */
export class ScriptedProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly signals: AbortSignal[] = [];
  readonly #script: readonly Step[];

  constructor(name: string, script: readonly Step[], model = `${name}-model`) {
    this.name = name;
    this.model = model;
    this.#script = script;
  }

  get calls(): number {
    return this.signals.length;
  }

  async generate(_prompt: string, { signal }: GenerateOptions): Promise<ProviderResult> {
    const step = this.#script[Math.min(this.calls, this.#script.length - 1)];
    this.signals.push(signal);

    if (step === undefined) throw new Error(`${this.name} has an empty script`);
    if (step instanceof ProviderError) throw step;
    if (step === 'hang') {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    }
    return {
      text: `answer from ${this.name}`,
      model: this.model,
      usage: { inputTokens: 10, outputTokens: 20 },
      finishReason: 'stop',
    };
  }
}

export const serverError = () => new ProviderError('server_error', 'HTTP 503: unavailable', 503);
export const badRequest = () => new ProviderError('bad_request', 'HTTP 400: rejected', 400);

export const blockedPrompt = () =>
  new ProviderError('invalid_response', 'empty content (reason: SAFETY)', 200, { causedByPrompt: true });

export function attempt(overrides: Partial<Attempt> = {}): Attempt {
  return {
    provider: 'a',
    model: 'a-model',
    status: 'success',
    errorType: null,
    httpStatus: 200,
    errorMessage: null,
    startedAt: new Date('2026-01-01T00:00:00Z'),
    latencyMs: 100,
    inputTokens: 10,
    outputTokens: 20,
    costUsd: 0.5,
    finishReason: 'stop',
    ...overrides,
  };
}

export function record(overrides: Partial<RequestRecord> = {}): RequestRecord {
  const attempts = overrides.attempts ?? [attempt()];
  return {
    requestId: 'request',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    source: 'api',
    status: 'success',
    prompt: 'hi',
    response: 'hello',
    finalProvider: 'a',
    finalModel: 'a-model',
    queueWaitMs: 0,
    latencyMs: 100,
    attemptCount: attempts.length,
    attempts,
    inputTokens: 10,
    outputTokens: 20,
    totalTokens: 30,
    costUsd: 0.5,
    runId: null,
    promptId: null,
    requestedProviders: null,
    ...overrides,
  };
}
