import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { decide, parsePrompts, runBenchmark } from '../../scripts/lib/benchmarkRun.ts';
import type { BenchmarkDeps, Prompt } from '../../scripts/lib/benchmarkRun.ts';
import { renderSummary, summarize } from '../../scripts/lib/benchmarkSummary.ts';
import { InMemoryCircuitBreaker } from '../../src/core/circuitBreaker.ts';
import { LlmService } from '../../src/core/llmService.ts';
import { RequestQueue } from '../../src/core/requestQueue.ts';
import { ProviderError } from '../../src/errors.ts';
import { InMemoryRequestStore, listAll } from '../../src/store/requestStore.ts';
import type { Attempt, ErrorType, Provider } from '../../src/types.ts';
import { ScriptedProvider, attempt, record, serverError } from '../helpers.ts';

const RUN_ID = 'run-1';
const rateLimited = () => new ProviderError('rate_limited', 'HTTP 429: slow down', 429);
const prompts: Prompt[] = [1, 2, 3, 4].map((n) => ({ id: `p${n}`, category: 'factual', text: `question ${n}` }));

const failure = (errorType: ErrorType, overrides: Partial<Attempt> = {}) =>
  attempt({ status: 'error', errorType, inputTokens: null, outputTokens: null, ...overrides });
const result = (promptId: string, only: Attempt) => record({ promptId, runId: RUN_ID, attempts: [only] });

function setUp(providers: Provider[], overrides: Partial<BenchmarkDeps> = {}) {
  const store = overrides.store ?? new InMemoryRequestStore();
  const service = new LlmService({
    providers,
    queue: new RequestQueue({ maxConcurrent: 1, maxPerWindow: 1_000, windowMs: 1, maxQueued: 1 }),
    store,
    prices: {},
    createBreaker: () => new InMemoryCircuitBreaker({ failureThreshold: Number.POSITIVE_INFINITY, cooldownMs: 0 }),
    attemptTimeoutMs: 1_000,
    maxOutputTokens: 64,
    logError: () => {},
  });
  const sleep = vi.fn(async () => {});
  return { store, sleep, deps: { service, store, prompts, runId: RUN_ID, intervalMs: 5, sleep, log: () => {}, ...overrides } };
}

describe('parsePrompts', () => {
  it('accepts the committed prompts: seven in each category', async () => {
    const committed = parsePrompts(await readFile(new URL('../../benchmark/prompts.json', import.meta.url), 'utf8'));
    const sizes = [...Map.groupBy(committed, ({ category }) => category).values()].map((group) => group.length);
    expect(sizes).toEqual([7, 7, 7, 7, 7]);
  });

  it('rejects duplicate ids', () => {
    expect(() => parsePrompts(JSON.stringify([prompts[0], prompts[0]]))).toThrow(/unique/);
  });
});

describe('decide', () => {
  it('skips a pair that is already stored, even when it failed', () => {
    const history = [result('p1', failure('server_error'))];
    expect(decide(history, 'p1', 'a')).toBe('already_recorded');
    expect(decide(history, 'p1', 'b')).toBe('call');
    expect(decide(history, 'p2', 'a')).toBe('call');
  });

  it.each<[string, (ErrorType | null)[], string]>([
    ['one rate limit', ['rate_limited'], 'call'],
    ['two in a row', ['rate_limited', 'rate_limited'], 'quota_exhausted'],
    ['two, but a success in between', ['rate_limited', null, 'rate_limited'], 'call'],
    ['two other errors in a row', ['server_error', 'timeout'], 'call'],
  ])('with %s decides %#', (_name, errors, expected) => {
    const history = errors.map((type, index) => result(`old-${index}`, type ? failure(type) : attempt()));
    expect(decide(history, 'new', 'a')).toBe(expected);
  });
});

describe('runBenchmark', () => {
  it('pins each call to one provider, so failover cannot hide a failure', async () => {
    const { store, deps } = setUp([new ScriptedProvider('a', [serverError()]), new ScriptedProvider('b', ['ok'])]);
    await runBenchmark(deps);

    const records = await listAll(store, 'benchmark');
    expect(records).toHaveLength(8);
    expect(records.every(({ attemptCount, runId }) => attemptCount === 1 && runId === RUN_ID)).toBe(true);
    // Four failures in a row are all real calls: the breaker never opened.
    expect(records.filter(({ attempts }) => attempts[0]?.errorType === 'server_error')).toHaveLength(4);
  });

  it('resumes after an interruption without repeating stored calls', async () => {
    const provider = new ScriptedProvider('a', ['ok']);
    const { store, deps } = setUp([provider]);
    await runBenchmark({ ...deps, prompts: prompts.slice(0, 3) });
    const records = await runBenchmark(deps);

    expect(provider.calls).toBe(4);
    expect(records.map(({ promptId }) => promptId)).toEqual(['p1', 'p2', 'p3', 'p4']);
    await expect(listAll(store)).resolves.toHaveLength(4);
  });

  it('ignores the records of other runs', async () => {
    const provider = new ScriptedProvider('a', ['ok']);
    const { deps } = setUp([provider]);
    await runBenchmark({ ...deps, runId: 'another-run' });
    await runBenchmark(deps);
    expect(provider.calls).toBe(8);
  });

  it('stops a provider after two rate limits in a row, also after a restart', async () => {
    const limited = new ScriptedProvider('a', [rateLimited()]);
    const healthy = new ScriptedProvider('b', ['ok']);
    const { deps } = setUp([limited, healthy]);
    await runBenchmark(deps);
    await runBenchmark(deps);
    expect(limited.calls).toBe(2);
    expect(healthy.calls).toBe(4);
  });

  it('waits between prompts only', async () => {
    const { sleep, deps } = setUp([new ScriptedProvider('a', ['ok']), new ScriptedProvider('b', ['ok'])]);
    await runBenchmark(deps);
    expect(sleep.mock.calls).toEqual([[5], [5], [5]]);
  });

  it('stops at once when a result was not stored', async () => {
    const provider = new ScriptedProvider('a', ['ok']);
    const store = new InMemoryRequestStore();
    vi.spyOn(store, 'save').mockRejectedValue(new Error('disk full'));
    const { deps } = setUp([provider], { store });
    await expect(runBenchmark(deps)).rejects.toThrow('p1 on a was not stored');
    expect(provider.calls).toBe(1);
  });
});

describe('summarize', () => {
  it('counts rate limits apart from errors and measures successes only', () => {
    const [row] = summarize([
      result('p1', attempt({ latencyMs: 100, inputTokens: 10, outputTokens: 4 })),
      result('p2', attempt({ latencyMs: 300, inputTokens: 20, outputTokens: 8 })),
      result('p3', failure('timeout', { latencyMs: 15_000 })),
      result('p4', failure('rate_limited', { latencyMs: 1 })),
    ]);
    expect(row).toMatchObject({ n: 4, ok: 2, rateLimited: 1, otherErrors: 1, p50Ms: 100, p95Ms: 300 });
    expect(row).toMatchObject({ avgInputTokens: 15, avgOutputTokens: 6 });
    expect(row?.errorRate).toBeCloseTo(1 / 3);
  });

  it('leaves unknown usage out of the averages', () => {
    const unknown = attempt({ inputTokens: null, outputTokens: null });
    const [row] = summarize([result('p1', unknown), result('p2', attempt())]);
    expect(row).toMatchObject({ avgInputTokens: 10, avgOutputTokens: 20 });
  });

  it('keeps two models of one provider apart', () => {
    const rows = summarize([result('p1', attempt({ model: 'y' })), result('p2', attempt({ model: 'x' }))]);
    expect(rows.map(({ model, n }) => [model, n])).toEqual([['x', 1], ['y', 1]]);
  });
});

describe('renderSummary', () => {
  it('names the runs and shows n/a instead of a made-up zero', () => {
    const text = renderSummary([
      record({ runId: 'day-2', attempts: [failure('rate_limited')] }),
      record({ runId: 'day-1', attempts: [failure('rate_limited')] }),
    ]);
    expect(text).toContain('run ids: day-1, day-2');
    expect(text).toContain('| a | a-model | 2 | 0 | 2 | 0 | n/a | n/a | n/a | n/a | n/a |');
  });
});
