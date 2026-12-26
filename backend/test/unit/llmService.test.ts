import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmService, UnknownProviderError } from '../../src/core/llmService.ts';
import type { LlmServiceDeps } from '../../src/core/llmService.ts';
import { RequestQueue } from '../../src/core/requestQueue.ts';
import type { Provider } from '../../src/types.ts';
import { ScriptedProvider, badRequest, serverError } from '../helpers.ts';

const COOLDOWN_MS = 30_000;
const ATTEMPT_TIMEOUT_MS = 5_000;

function createQueue(maxConcurrent = 10) {
  return new RequestQueue({ maxConcurrent, maxPerWindow: 1_000, windowMs: 60_000, maxQueued: 100 });
}

function createService(providers: Provider[], overrides: Partial<LlmServiceDeps> = {}) {
  return new LlmService({
    providers,
    queue: createQueue(),
    breaker: { failureThreshold: 3, cooldownMs: COOLDOWN_MS },
    attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
    maxOutputTokens: 256,
    ...overrides,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LlmService failover', () => {
  it('answers from the first healthy provider without calling the next', async () => {
    const a = new ScriptedProvider('a', ['ok']);
    const b = new ScriptedProvider('b', ['ok']);

    const { record } = await createService([a, b]).generate({ prompt: 'hi' });

    expect(record).toMatchObject({
      status: 'success',
      source: 'api',
      prompt: 'hi',
      response: 'answer from a',
      finalProvider: 'a',
      finalModel: 'a-model',
      attemptCount: 1,
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
    });
    expect(b.calls).toBe(0);
  });

  it('records every attempt in order until a provider answers', async () => {
    const service = createService([
      new ScriptedProvider('a', [serverError()]),
      new ScriptedProvider('b', [badRequest()]),
      new ScriptedProvider('c', ['ok']),
    ]);

    const { record } = await service.generate({ prompt: 'hi' });

    expect(record).toMatchObject({ status: 'success', finalProvider: 'c', attemptCount: 3 });
    expect(record.attempts).toMatchObject([
      { provider: 'a', status: 'error', errorType: 'server_error', httpStatus: 503 },
      { provider: 'b', status: 'error', errorType: 'bad_request', httpStatus: 400 },
      { provider: 'c', status: 'success', errorType: null, httpStatus: 200 },
    ]);
  });

  it('skips a provider with an open breaker, then lets one trial close it', async () => {
    const a = new ScriptedProvider('a', [serverError(), serverError(), serverError(), 'ok']);
    const service = createService([a, new ScriptedProvider('b', ['ok'])]);
    for (let i = 0; i < 3; i += 1) {
      await service.generate({ prompt: 'hi' });
    }

    const whileOpen = await service.generate({ prompt: 'hi' });
    expect(a.calls).toBe(3);
    expect(whileOpen.record.attempts).toMatchObject([
      { provider: 'a', status: 'skipped', errorType: 'breaker_open', httpStatus: null, latencyMs: 0 },
      { provider: 'b', status: 'success' },
    ]);

    vi.advanceTimersByTime(COOLDOWN_MS);
    const trial = await service.generate({ prompt: 'hi' });
    expect(a.calls).toBe(4);
    expect(trial.record.finalProvider).toBe('a');
    expect(service.providerStates()[0]).toMatchObject({ name: 'a', breaker: { state: 'closed' } });
  });

  it('does not blame a provider for bad requests', async () => {
    const a = new ScriptedProvider('a', [badRequest()]);
    const service = createService([a, new ScriptedProvider('b', ['ok'])]);
    for (let i = 0; i < 5; i += 1) {
      await service.generate({ prompt: 'hi' });
    }

    expect(a.calls).toBe(5);
    expect(service.providerStates()[0]?.breaker).toMatchObject({ state: 'closed', consecutiveFailures: 0 });
  });

  it('cancels a hanging provider at the timeout and moves on', async () => {
    const a = new ScriptedProvider('a', ['hang']);
    const pending = createService([a, new ScriptedProvider('b', ['ok'])]).generate({ prompt: 'hi' });

    await vi.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS);
    const { record } = await pending;

    expect(record.attempts).toMatchObject([
      { provider: 'a', status: 'error', errorType: 'timeout', latencyMs: ATTEMPT_TIMEOUT_MS },
      { provider: 'b', status: 'success' },
    ]);
    expect(a.signals[0]?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('calls only the requested provider, with no failover beyond it', async () => {
    const a = new ScriptedProvider('a', ['ok']);
    const b = new ScriptedProvider('b', [serverError()]);

    const { record } = await createService([a, b]).generate({ prompt: 'hi', providers: ['b'] });

    expect(record).toMatchObject({ status: 'failed', attemptCount: 1, requestedProviders: ['b'] });
    expect(a.calls).toBe(0);
  });

  it('rejects an unknown provider name instead of silently dropping it', async () => {
    const service = createService([new ScriptedProvider('a', ['ok'])]);
    await expect(service.generate({ prompt: 'hi', providers: ['a', 'typo'] })).rejects.toBeInstanceOf(
      UnknownProviderError,
    );
  });
});
