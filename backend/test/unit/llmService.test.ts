import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryCircuitBreaker } from '../../src/core/circuitBreaker.ts';
import type { CircuitBreakerOptions } from '../../src/core/circuitBreaker.ts';
import { LlmService, UnknownProviderError } from '../../src/core/llmService.ts';
import type { LlmServiceDeps } from '../../src/core/llmService.ts';
import { RequestQueue } from '../../src/core/requestQueue.ts';
import { InMemoryRequestStore, listAll } from '../../src/store/requestStore.ts';
import type { Provider } from '../../src/types.ts';
import { ScriptedProvider, badRequest, blockedPrompt, serverError } from '../helpers.ts';

const COOLDOWN_MS = 30_000;
const ATTEMPT_TIMEOUT_MS = 5_000;

function createQueue(maxConcurrent = 10) {
  return new RequestQueue({ maxConcurrent, maxPerWindow: 1_000, windowMs: 60_000, maxQueued: 100 });
}

const breakers = (options: CircuitBreakerOptions) => () => new InMemoryCircuitBreaker(options);

function createService(providers: Provider[], overrides: Partial<LlmServiceDeps> = {}) {
  return new LlmService({
    providers,
    queue: createQueue(),
    store: new InMemoryRequestStore(),
    prices: {},
    createBreaker: breakers({ failureThreshold: 3, cooldownMs: COOLDOWN_MS }),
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
      { provider: 'b', status: 'error', errorType: 'bad_request', httpStatus: 400, finishReason: null },
      { provider: 'c', status: 'success', errorType: null, httpStatus: 200, finishReason: 'stop' },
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
    expect((await service.providerStates())[0]).toMatchObject({ name: 'a', breaker: { state: 'closed' } });
  });

  it.each([
    ['requests it rejected', badRequest],
    ['prompts it blocked', blockedPrompt],
  ])('does not blame a provider for %s', async (_label, failure) => {
    const a = new ScriptedProvider('a', [failure()]);
    const service = createService([a, new ScriptedProvider('b', ['ok'])]);
    for (let i = 0; i < 5; i += 1) {
      await service.generate({ prompt: 'hi' });
    }

    expect(a.calls).toBe(5);
    expect((await service.providerStates())[0]?.breaker).toMatchObject({ state: 'closed', consecutiveFailures: 0 });
  });

  it('keeps the cool-down when the system clock is set back', async () => {
    const a = new ScriptedProvider('a', [serverError(), 'ok']);
    const service = createService([a], { createBreaker: breakers({ failureThreshold: 1, cooldownMs: COOLDOWN_MS }) });
    await service.generate({ prompt: 'hi' });
    vi.setSystemTime(Date.now() - 3_600_000);

    expect((await service.providerStates())[0]?.breaker).toMatchObject({ state: 'open', retryInMs: COOLDOWN_MS });
    vi.advanceTimersByTime(COOLDOWN_MS);
    const { record } = await service.generate({ prompt: 'hi' });
    expect(record.status).toBe('success');
  });

  it('lets only the trial close a breaker, not a slow call from before the outage', async () => {
    let answerSlowCall = () => {};
    const provider: Provider = {
      name: 'a',
      model: 'a-model',
      generate: async (prompt) => {
        if (prompt === 'down') throw serverError();
        if (prompt === 'slow') await new Promise<void>((resolve) => (answerSlowCall = resolve));
        if (prompt === 'trial') await new Promise((resolve) => setTimeout(resolve, 1_000));
        return { text: 'done', model: 'a-model', usage: null, finishReason: null };
      },
    };
    // The cool-down is shorter than the timeout, so the slow call outlives it.
    const service = createService([provider], { createBreaker: breakers({ failureThreshold: 3, cooldownMs: 100 }) });
    const state = async () => (await service.providerStates())[0]?.breaker.state;

    const slow = service.generate({ prompt: 'slow' });
    for (let i = 0; i < 3; i += 1) await service.generate({ prompt: 'down' });
    await vi.advanceTimersByTimeAsync(100);
    const trial = service.generate({ prompt: 'trial' });
    expect(await state()).toBe('half_open');

    answerSlowCall();
    await slow;
    expect(await state()).toBe('half_open');

    await vi.advanceTimersByTimeAsync(1_000);
    await trial;
    expect(await state()).toBe('closed');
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

describe('LlmService persistence', () => {
  it('stores one record with every attempt when all providers fail', async () => {
    const store = new InMemoryRequestStore();
    const service = createService(
      [new ScriptedProvider('a', [serverError()]), new ScriptedProvider('b', [serverError()])],
      { store },
    );

    const { record, persisted } = await service.generate({ prompt: 'hi' });

    expect(persisted).toBe(true);
    expect(record).toMatchObject({ status: 'failed', response: null, finalProvider: null, costUsd: null });
    const stored = await listAll(store);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject(record);
    expect(stored[0]?.attempts).toHaveLength(2);
  });

  it('computes cost from tokens and list prices', async () => {
    const service = createService([new ScriptedProvider('a', ['ok'])], {
      prices: { 'a:a-model': { inputPerMTok: 1, outputPerMTok: 2 } },
    });

    const { record } = await service.generate({ prompt: 'hi' });

    const expected = (10 * 1 + 20 * 2) / 1_000_000;
    expect(record.costUsd).toBe(expected);
    expect(record.attempts[0]?.costUsd).toBe(expected);
  });

  it('reports an unknown price as null, not as free', async () => {
    const { record } = await createService([new ScriptedProvider('a', ['ok'])]).generate({ prompt: 'hi' });
    expect(record.costUsd).toBeNull();
    expect(record.attempts[0]?.costUsd).toBeNull();
  });

  it('still answers when the store is down', async () => {
    const store = new InMemoryRequestStore();
    const failure = new Error('store is down');
    vi.spyOn(store, 'save').mockRejectedValue(failure);
    const logError = vi.fn();
    const service = createService([new ScriptedProvider('a', ['ok'])], { store, logError });

    const { record, persisted } = await service.generate({ prompt: 'hi' });

    expect(record.response).toBe('answer from a');
    expect(persisted).toBe(false);
    expect(logError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(record.requestId), failure);
  });

  it('does not keep the caller waiting for a store that hangs', async () => {
    const store = new InMemoryRequestStore();
    let failLate: (reason: Error) => void = () => {};
    vi.spyOn(store, 'save').mockReturnValue(new Promise((_resolve, reject) => (failLate = reject)));
    const logError = vi.fn();
    const service = createService([new ScriptedProvider('a', ['ok'])], { store, logError });

    const pending = service.generate({ prompt: 'hi' });
    await vi.advanceTimersByTimeAsync(2_000);
    const { record, persisted } = await pending;

    expect(record.response).toBe('answer from a');
    expect(persisted).toBe(false);
    expect(logError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(record.requestId), expect.any(Error));

    // The write can still fail after we stopped waiting. Unhandled, that would end the process.
    failLate(new Error('store gave up'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logError).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('measures latency correctly when the system clock is set back during a call', async () => {
    const provider: Provider = {
      name: 'a',
      model: 'a-model',
      generate: async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        vi.setSystemTime(Date.now() - 60_000);
        return { text: 'done', model: 'a-model', usage: null, finishReason: null };
      },
    };

    const pending = createService([provider]).generate({ prompt: 'hi' });
    await vi.advanceTimersByTimeAsync(250);
    const { record } = await pending;

    expect(record.latencyMs).toBe(250);
    expect(record.attempts[0]?.latencyMs).toBe(250);
  });

  it('reports queue wait separately from provider latency', async () => {
    const delays: Record<string, number> = { slow: 1_000, quick: 200 };
    const provider: Provider = {
      name: 'a',
      model: 'a-model',
      generate: async (prompt) => {
        await new Promise((resolve) => setTimeout(resolve, delays[prompt]));
        return { text: 'done', model: 'a-model', usage: null, finishReason: null };
      },
    };
    const service = createService([provider], { queue: createQueue(1) });

    const both = Promise.all([service.generate({ prompt: 'slow' }), service.generate({ prompt: 'quick' })]);
    await vi.advanceTimersByTimeAsync(1_200);
    const [first, second] = await both;

    expect(first.record).toMatchObject({ queueWaitMs: 0, latencyMs: 1_000 });
    expect(second.record).toMatchObject({ queueWaitMs: 1_000, latencyMs: 200 });
  });
});
