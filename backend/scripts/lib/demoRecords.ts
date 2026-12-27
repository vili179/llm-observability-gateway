import { randomUUID } from 'node:crypto';
import { seededRandom } from '../../src/providers/mock.ts';
import type { Attempt, RequestRecord } from '../../src/types.ts';

const PROVIDERS = ['mock-a', 'mock-b', 'mock-c'];
const FAILURE_RATE = 0.3;

/**
 * Made-up requests spread over the time before `now`, oldest first. Every record says so: the
 * source is "demo", the providers are mocks and the prompts call themselves synthetic.
 */
export function demoRecords(options: { count: number; now: Date; spanMs: number; seed: number }): RequestRecord[] {
  const { count, now, spanMs, seed } = options;
  const random = seededRandom(seed);
  return Array.from({ length: count }, (_, index) => {
    const createdAt = new Date(now.getTime() - spanMs + (spanMs * (index + random())) / count);
    return demoRecord(index + 1, createdAt, random);
  });
}

function demoRecord(number: number, createdAt: Date, random: () => number): RequestRecord {
  const attempts: Attempt[] = [];
  let startedAt = createdAt.getTime();
  for (const provider of PROVIDERS) {
    // Every provider can fail here, so that the dashboard also shows a few failed requests.
    const failed = random() < FAILURE_RATE;
    const latencyMs = Math.round(200 + random() * 600);
    attempts.push({
      provider,
      model: 'mock-model',
      status: failed ? 'error' : 'success',
      errorType: failed ? 'server_error' : null,
      httpStatus: failed ? 503 : 200,
      errorMessage: failed ? 'simulated failure' : null,
      startedAt: new Date(startedAt),
      latencyMs,
      inputTokens: failed ? null : Math.round(20 + random() * 80),
      outputTokens: failed ? null : Math.round(30 + random() * 200),
      // A mock has no price, and an invented one could be mistaken for a measurement.
      costUsd: null,
      finishReason: failed ? null : 'stop',
    });
    startedAt += latencyMs;
    if (!failed) break;
  }

  const winner = attempts.find(({ status }) => status === 'success');
  return {
    requestId: randomUUID(),
    createdAt,
    source: 'demo',
    status: winner ? 'success' : 'failed',
    prompt: `Synthetic demo prompt ${number}`,
    response: winner ? `Synthetic answer from ${winner.provider}` : null,
    finalProvider: winner?.provider ?? null,
    finalModel: winner?.model ?? null,
    queueWaitMs: 0,
    latencyMs: startedAt - createdAt.getTime(),
    attemptCount: attempts.length,
    attempts,
    inputTokens: winner?.inputTokens ?? null,
    outputTokens: winner?.outputTokens ?? null,
    totalTokens: winner ? (winner.inputTokens ?? 0) + (winner.outputTokens ?? 0) : null,
    costUsd: null,
    runId: null,
    promptId: null,
    requestedProviders: null,
  };
}
