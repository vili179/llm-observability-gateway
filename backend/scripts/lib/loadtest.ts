import { z } from 'zod';
import { percentile } from '../../src/store/requestStore.ts';

/** Stored in every result file, so that no copy of the numbers can pass for real traffic. */
export const LOAD_TEST_KIND = 'LOAD TEST (mock providers, injected failures)';

const REQUEST_TIMEOUT_MS = 30_000;

/** One request as the client saw it. */
export interface Sample {
  /** The HTTP status, or 'network_error' when no complete response arrived. */
  outcome: number | 'network_error';
  latencyMs: number;
  /** Zero unless the request succeeded. Includes attempts that an open breaker skipped. */
  attempts: number;
  /** An open breaker kept at least one provider from being called. */
  breakerSkipped: boolean;
  persisted: boolean;
}

export interface LoadStats {
  requests: number;
  requestsPerSecond: number;
  successRate: number | null;
  byHttpStatus: Record<string, number>;
  /** Successful requests with more than one attempt. */
  usedFailover: number;
  /** The part of usedFailover where an open breaker skipped a provider, which costs no time. */
  breakerSkipped: number;
  /** Successful requests whose record was lost. Anything but zero means the database was failing. */
  notPersisted: number;
  latencyMs: { p50: number | null; p95: number | null; p99: number | null };
}

export interface LoadResult extends LoadStats {
  kind: typeof LOAD_TEST_KIND;
  label: string;
  finishedAt: string;
  providers: string[];
  settings: Record<string, string | number>;
}

export interface LoadOptions {
  url: string;
  apiKey: string;
  label: string;
  seconds: number;
  concurrency: number;
  /** How the server was configured. The server does not report this itself. */
  serverSettings?: Record<string, string>;
}

const providersSchema = z.object({ providers: z.array(z.object({ name: z.string(), model: z.string() })).min(1) });
const generatedSchema = z.object({ attempts: z.array(z.object({ status: z.string() })), persisted: z.boolean() });

/** Throws unless every provider is a mock. A load test on real ones would burn quota or money. */
export function mockProviderNames(body: unknown): string[] {
  const { providers } = providersSchema.parse(body);
  const real = providers.filter(({ model }) => model !== 'mock-model').map(({ name }) => name);
  if (real.length > 0) throw new Error(`refusing to run: these providers are not mocks: ${real.join(', ')}`);
  return providers.map(({ name }) => name);
}

/**
 * Closed loop: each worker sends its next request only after the previous answer.
 * A slow server therefore receives fewer requests, and queueing delay under a fixed arrival
 * rate is not measured. That suits a comparison of scenarios, not a search for the capacity limit.
 */
export async function runLoad(options: LoadOptions): Promise<LoadResult> {
  const { url, apiKey, label, seconds, concurrency, serverSettings } = options;
  const response = await fetch(`${url}/api/providers`);
  if (!response.ok) throw new Error(`GET /api/providers answered HTTP ${response.status}`);
  const providers = mockProviderNames(await response.json());

  const samples: Sample[] = [];
  const startedAt = performance.now();
  const deadline = startedAt + seconds * 1_000;
  const worker = async () => {
    while (performance.now() < deadline) samples.push(await sendOne(url, apiKey));
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  // Not `seconds`: requests in flight at the deadline still finish and are counted.
  const elapsedMs = performance.now() - startedAt;

  return {
    kind: LOAD_TEST_KIND,
    label,
    finishedAt: new Date().toISOString(),
    providers,
    settings: { seconds, concurrency, ...serverSettings },
    ...summarizeSamples(samples, elapsedMs),
  };
}

const NO_ANSWER = { attempts: 0, breakerSkipped: false, persisted: false };

async function sendOne(url: string, apiKey: string): Promise<Sample> {
  const startedAt = performance.now();
  const since = () => performance.now() - startedAt;
  try {
    const response = await fetch(`${url}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ prompt: 'load test prompt' }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await response.json();
    const latencyMs = since();
    if (response.status !== 200) return { ...NO_ANSWER, outcome: response.status, latencyMs };
    const { attempts, persisted } = generatedSchema.parse(body);
    const breakerSkipped = attempts.some(({ status }) => status === 'skipped');
    return { outcome: 200, latencyMs, attempts: attempts.length, breakerSkipped, persisted };
  } catch (err) {
    // An answer we cannot read is a bug in this script or the API, not a result.
    if (err instanceof z.ZodError) throw err;
    return { ...NO_ANSWER, outcome: 'network_error', latencyMs: since() };
  }
}

export function summarizeSamples(samples: readonly Sample[], elapsedMs: number): LoadStats {
  const successes = samples.filter(({ outcome }) => outcome === 200);
  // Failed requests count too: leaving them out would hide the time that callers lost on them.
  const latencies = samples.map(({ latencyMs }) => latencyMs);
  const at = (p: number) => {
    const value = percentile(latencies, p);
    return value === null ? null : round(value, 1);
  };
  const byOutcome = Map.groupBy(samples, ({ outcome }) => String(outcome));

  return {
    requests: samples.length,
    requestsPerSecond: round(samples.length / (elapsedMs / 1_000), 1),
    successRate: samples.length === 0 ? null : round(successes.length / samples.length, 4),
    byHttpStatus: Object.fromEntries([...byOutcome].map(([outcome, group]) => [outcome, group.length])),
    usedFailover: successes.filter(({ attempts }) => attempts > 1).length,
    breakerSkipped: successes.filter(({ breakerSkipped }) => breakerSkipped).length,
    notPersisted: successes.filter(({ persisted }) => !persisted).length,
    latencyMs: { p50: at(50), p95: at(95), p99: at(99) },
  };
}

export function round(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

/** The middle value. With an even count, the mean of the two in the middle. */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('no values');
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle]!;
  return sorted.length % 2 === 1 ? upper : (sorted[middle - 1]! + upper) / 2;
}
