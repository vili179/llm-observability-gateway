import { ProviderError } from '../src/errors.ts';
import type { GenerateOptions, Provider, ProviderResult } from '../src/types.ts';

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
    };
  }
}

export const serverError = () => new ProviderError('server_error', 'HTTP 503: unavailable', 503);
export const badRequest = () => new ProviderError('bad_request', 'HTTP 400: rejected', 400);
