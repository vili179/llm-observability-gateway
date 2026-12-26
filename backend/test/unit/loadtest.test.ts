import { describe, expect, it } from 'vitest';
import { LOAD_TEST_KIND, median, mockProviderNames, summarizeSamples } from '../../scripts/lib/loadtest.ts';
import type { LoadResult, Sample } from '../../scripts/lib/loadtest.ts';
import { renderReport } from '../../scripts/lib/loadtestReport.ts';

const sample = (overrides: Partial<Sample> = {}): Sample => ({
  outcome: 200,
  latencyMs: 50,
  attempts: 1,
  breakerSkipped: false,
  persisted: true,
  ...overrides,
});

describe('mockProviderNames', () => {
  it('returns the names when every provider is a mock', () => {
    const providers = ['mock-a', 'mock-b'].map((name) => ({ name, model: 'mock-model' }));
    expect(mockProviderNames({ providers })).toEqual(['mock-a', 'mock-b']);
  });

  it('refuses a server with even one real provider', () => {
    const providers = [
      { name: 'mock-a', model: 'mock-model' },
      { name: 'groq', model: 'some-model' },
    ];
    expect(() => mockProviderNames({ providers })).toThrow('not mocks: groq');
    expect(() => mockProviderNames({ providers: [] })).toThrow();
  });
});

describe('summarizeSamples', () => {
  it('counts outcomes, failovers and lost records', () => {
    const stats = summarizeSamples(
      [
        sample(),
        sample({ attempts: 2 }),
        sample({ attempts: 2, breakerSkipped: true }),
        sample({ persisted: false }),
        sample({ outcome: 502, attempts: 0, persisted: false }),
        sample({ outcome: 'network_error', attempts: 0, persisted: false }),
      ],
      2_000,
    );
    expect(stats).toMatchObject({
      requests: 6,
      requestsPerSecond: 3,
      successRate: 0.6667,
      byHttpStatus: { 200: 4, 502: 1, network_error: 1 },
      usedFailover: 2,
      breakerSkipped: 1,
      notPersisted: 1,
    });
  });

  it('includes failed requests in the percentiles', () => {
    const samples = Array.from({ length: 100 }, (_, i) => sample({ latencyMs: i + 1, outcome: i < 90 ? 200 : 502 }));
    expect(summarizeSamples(samples, 1_000).latencyMs).toEqual({ p50: 50, p95: 95, p99: 99 });
  });

  it('reports no rate or latency without requests', () => {
    expect(summarizeSamples([], 1_000)).toMatchObject({ requests: 0, successRate: null, latencyMs: { p95: null } });
  });
});

describe('median', () => {
  it.each([
    [[3, 1, 2], 2],
    [[4, 1, 3, 2], 2.5],
  ])('of %j is %d', (values, expected) => {
    expect(median(values)).toBe(expected);
  });
});

describe('renderReport', () => {
  const result = (successRate: number, p95: number): LoadResult => ({
    kind: LOAD_TEST_KIND,
    label: 'test',
    finishedAt: '2026-01-01T00:00:00.000Z',
    providers: ['mock-a'],
    settings: {},
    requests: 100,
    requestsPerSecond: 10,
    successRate,
    byHttpStatus: { 200: 100 },
    usedFailover: 0,
    breakerSkipped: 0,
    notPersisted: 0,
    latencyMs: { p50: 1, p95, p99: 1 },
  });

  it('compares the medians of the scenarios', () => {
    // Each scenario has one outlier, which must not reach the headline.
    const rounds = Object.entries({
      A: [result(1, 70), result(1, 72), result(1, 900)],
      B: [result(0.7, 70), result(0.71, 70), result(0.1, 70)],
      C: [result(1, 130), result(1, 132), result(1, 10)],
      D: [result(1, 75), result(1, 76), result(1, 800)],
    }).flatMap(([scenario, results]) => results.map((r, index) => ({ scenario, round: index + 1, result: r })));

    const report = renderReport(rounds);
    expect(report).toContain('without and with failover: **70.0% and 100.0%**');
    expect(report).toContain('p95 overhead of failover: **58.0 ms**');
    expect(report).toContain('with the breaker on: **4.0 ms**');
  });
});
