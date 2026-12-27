import { setTimeout as sleep } from 'node:timers/promises';
import { ProviderError } from '../errors.ts';
import type { GenerateOptions, Provider, ProviderResult } from '../types.ts';

/** Mulberry32: small and repeatable, which is all a simulation needs. Not for anything secret. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// A rough rule of thumb, good enough for made-up usage numbers.
const CHARS_PER_TOKEN = 4;

export interface MockProviderConfig {
  name: string;
  latencyMs: number;
  /** Up to this much is added to latencyMs, at random. */
  jitterMs: number;
  /** From 0 (never fails) to 1 (always fails). */
  failureRate: number;
  seed: number;
}

/** Simulates a provider without a network, for local development and load tests. */
export class MockProvider implements Provider {
  readonly name: string;
  readonly model = 'mock-model';
  readonly #config: MockProviderConfig;
  readonly #random: () => number;

  constructor(config: MockProviderConfig) {
    this.name = config.name;
    this.#config = config;
    this.#random = seededRandom(config.seed);
  }

  async generate(prompt: string, { signal }: GenerateOptions): Promise<ProviderResult> {
    const { failureRate, jitterMs, latencyMs } = this.#config;
    // Both drawn before waiting, so the sequence does not depend on which call finishes first.
    const delayMs = latencyMs + this.#random() * jitterMs;
    const fails = this.#random() < failureRate;

    await sleep(delayMs, undefined, { signal });
    if (fails) throw new ProviderError('server_error', 'simulated failure', 503);

    const text = `mock answer from ${this.name}`;
    return {
      text,
      model: this.model,
      usage: {
        inputTokens: Math.ceil(prompt.length / CHARS_PER_TOKEN),
        outputTokens: Math.ceil(text.length / CHARS_PER_TOKEN),
      },
      finishReason: 'stop',
    };
  }
}
