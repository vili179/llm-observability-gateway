import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryCircuitBreaker } from '../../src/core/circuitBreaker.ts';
import { LlmService } from '../../src/core/llmService.ts';
import { RequestQueue } from '../../src/core/requestQueue.ts';
import { InMemoryRequestStore } from '../../src/store/requestStore.ts';
import { startTelemetry } from '../../src/telemetry/otlp.ts';
import { RecordTelemetry } from '../../src/telemetry/recordTelemetry.ts';
import type { RequestRecord } from '../../src/types.ts';
import { ScriptedProvider, attempt, record } from '../helpers.ts';

const START = Date.parse('2026-01-01T00:00:00Z');

/** One skipped provider, one failed call, then an answer. Waited 40 ms in the queue. */
const failover = record({
  createdAt: new Date(START),
  queueWaitMs: 40,
  latencyMs: 350,
  prompt: 'SECRET prompt',
  response: 'SECRET answer',
  attempts: [
    attempt({ provider: 'openrouter', model: 'm1', status: 'skipped', errorType: 'breaker_open', httpStatus: null, latencyMs: 0, startedAt: new Date(START + 40), inputTokens: null, outputTokens: null }),
    attempt({ provider: 'groq', model: 'm2', status: 'error', errorType: 'server_error', httpStatus: 503, errorMessage: 'SECRET upstream body', latencyMs: 100, startedAt: new Date(START + 40), inputTokens: null, outputTokens: null }),
    attempt({ provider: 'gemini', model: 'm3', latencyMs: 250, startedAt: new Date(START + 140) }),
  ],
});

async function observe(...records: RequestRecord[]) {
  const spanExporter = new InMemorySpanExporter();
  const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const tracerProvider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })] });
  const meterProvider = new MeterProvider({ readers: [new PeriodicExportingMetricReader({ exporter: metricExporter })] });
  const telemetry = new RecordTelemetry(tracerProvider.getTracer('test'), meterProvider.getMeter('test'));

  for (const each of records) telemetry.observe(each);

  await meterProvider.forceFlush();
  const metrics = metricExporter.getMetrics().flatMap((batch) => batch.scopeMetrics.flatMap((scope) => scope.metrics));
  await meterProvider.shutdown();
  return {
    spans: spanExporter.getFinishedSpans(),
    points: (name: string) =>
      metrics
        .filter((metric) => metric.descriptor.name === name)
        .flatMap((metric) => metric.dataPoints.map(({ attributes, value }) => ({ attributes, value }))),
  };
}

const ms = ([seconds, nanos]: ReadableSpan['startTime']) => seconds * 1_000 + nanos / 1e6 - START;

describe('traces', () => {
  it('shows a failover as one trace: a span per call, and an event for the skipped provider', async () => {
    const { spans } = await observe(failover);

    const request = spans.find((span) => span.name === 'llm_gateway.request');
    const calls = spans.filter((span) => span !== request);
    expect(calls.map((span) => [span.name, span.kind, span.status.code, ms(span.startTime), ms(span.endTime)])).toEqual([
      ['chat m2', SpanKind.CLIENT, SpanStatusCode.ERROR, 40, 140],
      ['chat m3', SpanKind.CLIENT, SpanStatusCode.UNSET, 140, 390],
    ]);
    for (const call of calls) expect(call.parentSpanContext?.spanId).toBe(request?.spanContext().spanId);
    expect(request?.events).toMatchObject([
      { name: 'provider skipped', attributes: { 'gen_ai.provider.name': 'openrouter' } },
    ]);
    expect(request && [ms(request.startTime), ms(request.endTime)]).toEqual([0, 390]);
  });

  it('describes a call with the attributes of the GenAI conventions', async () => {
    const { spans } = await observe(failover);

    expect(spans.find((span) => span.name === 'chat m3')?.attributes).toEqual({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'gcp.gemini',
      'gen_ai.request.model': 'm3',
      'gen_ai.usage.input_tokens': 10,
      'gen_ai.usage.output_tokens': 20,
      'gen_ai.response.finish_reasons': ['stop'],
      'http.response.status_code': 200,
    });
  });

  it('gives every request a trace of its own', async () => {
    const { spans } = await observe(record(), record());

    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(2);
  });

  it('marks a request without an answer as an error', async () => {
    const { spans } = await observe(record({ status: 'failed', attempts: [] }));

    expect(spans[0]?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it('never exports prompts, answers or provider error messages', async () => {
    const { spans } = await observe(failover);

    const exported = JSON.stringify(spans.map(({ name, attributes, events, status }) => ({ name, attributes, events, status })));
    expect(exported).toContain('server_error');
    expect(exported).not.toContain('SECRET');
  });
});

describe('metrics', () => {
  it('counts called and skipped providers separately', async () => {
    const { points } = await observe(failover);

    expect(points('gen_ai.client.operation.duration')).toMatchObject([
      { attributes: { 'gen_ai.provider.name': 'groq', 'error.type': 'server_error' }, value: { count: 1, sum: 0.1 } },
      { attributes: { 'gen_ai.provider.name': 'gcp.gemini' }, value: { count: 1, sum: 0.25 } },
    ]);
    expect(points('llm_gateway.attempts.skipped')).toMatchObject([
      { attributes: { 'gen_ai.provider.name': 'openrouter' }, value: 1 },
    ]);
    expect(points('llm_gateway.request.duration')).toMatchObject([
      { attributes: { 'llm_gateway.request.status': 'success' }, value: { count: 1, sum: 0.39 } },
    ]);
  });

  it('leaves unknown token counts out instead of recording 0', async () => {
    const { points } = await observe(failover);

    expect(points('gen_ai.client.token.usage')).toMatchObject([
      { attributes: { 'gen_ai.provider.name': 'gcp.gemini', 'gen_ai.token.type': 'input' }, value: { count: 1, sum: 10 } },
      { attributes: { 'gen_ai.provider.name': 'gcp.gemini', 'gen_ai.token.type': 'output' }, value: { count: 1, sum: 20 } },
    ]);
  });

  it('keeps request ids out of the metric labels', async () => {
    const { points } = await observe(record({ requestId: 'one' }), record({ requestId: 'two' }));

    expect(points('gen_ai.client.operation.duration')).toHaveLength(1);
    expect(points('llm_gateway.request.duration')).toHaveLength(1);
  });
});

describe('telemetry failures', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('do not fail the request', async () => {
    const logError = vi.fn();
    const service = new LlmService({
      providers: [new ScriptedProvider('a', ['ok'])],
      queue: new RequestQueue({ maxConcurrent: 1, maxPerWindow: 10, windowMs: 60_000, maxQueued: 1 }),
      store: new InMemoryRequestStore(),
      prices: {},
      createBreaker: () => new InMemoryCircuitBreaker({ failureThreshold: 3, cooldownMs: 1_000 }),
      attemptTimeoutMs: 1_000,
      maxOutputTokens: 256,
      onRecord: () => {
        throw new Error('broken telemetry');
      },
      logError,
    });

    await expect(service.generate({ prompt: 'hi' })).resolves.toMatchObject({ persisted: true });
    expect(logError).toHaveBeenCalledOnce();
  });

  it('do not hold up a shutdown for long when the collector is unreachable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Port 9 is the discard service, which nothing here runs.
    const telemetry = startTelemetry('http://127.0.0.1:9');
    telemetry.observe(record());

    const startedAt = performance.now();
    await telemetry.close();
    expect(performance.now() - startedAt).toBeLessThan(4_000);
  });
});
