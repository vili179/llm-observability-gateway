import { SpanKind, SpanStatusCode, trace, ROOT_CONTEXT } from '@opentelemetry/api';
import type { Attributes, Counter, Histogram, Meter, Tracer } from '@opentelemetry/api';
import type { Attempt, RequestRecord } from '../types.ts';

/** Bucket boundaries that the OpenTelemetry GenAI conventions recommend. */
const DURATION_BUCKETS_S = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92];
const TOKEN_BUCKETS = Array.from({ length: 14 }, (_, exponent) => 4 ** exponent);

/** Names that the conventions define. Any other provider keeps the name from our configuration. */
const PROVIDER_NAMES: Record<string, string> = { gemini: 'gcp.gemini' };

const OPERATION = 'chat';

/**
 * Turns a finished request into one trace and a few metrics.
 *
 * Both are derived from the stored record instead of being measured again, so the dashboard and
 * Grafana cannot disagree about a request. Prompts, answers and provider error messages are left
 * out: telemetry has its own readers and retention, and an error message can quote the prompt.
 */
export class RecordTelemetry {
  readonly #tracer: Tracer;
  readonly #requestDuration: Histogram;
  readonly #operationDuration: Histogram;
  readonly #tokenUsage: Histogram;
  readonly #skippedAttempts: Counter;

  constructor(tracer: Tracer, meter: Meter) {
    this.#tracer = tracer;
    this.#requestDuration = meter.createHistogram('llm_gateway.request.duration', {
      description: 'Time from arrival to the last attempt, including the queue',
      unit: 's',
      advice: { explicitBucketBoundaries: DURATION_BUCKETS_S },
    });
    this.#operationDuration = meter.createHistogram('gen_ai.client.operation.duration', {
      description: 'Duration of one call to a provider',
      unit: 's',
      advice: { explicitBucketBoundaries: DURATION_BUCKETS_S },
    });
    this.#tokenUsage = meter.createHistogram('gen_ai.client.token.usage', {
      description: 'Tokens used by one call to a provider',
      unit: '{token}',
      advice: { explicitBucketBoundaries: TOKEN_BUCKETS },
    });
    this.#skippedAttempts = meter.createCounter('llm_gateway.attempts.skipped', {
      description: 'Attempts that an open circuit breaker prevented',
      unit: '{attempt}',
    });
  }

  observe(record: RequestRecord): void {
    this.#recordSpans(record);
    this.#recordMetrics(record);
  }

  #recordSpans(record: RequestRecord): void {
    const startedAt = record.createdAt.getTime();
    const request = this.#tracer.startSpan(
      'llm_gateway.request',
      {
        kind: SpanKind.INTERNAL,
        startTime: startedAt,
        attributes: {
          // The id of the stored record, to get from a trace to the prompt with the API key.
          'llm_gateway.request.id': record.requestId,
          'llm_gateway.request.source': record.source,
          'llm_gateway.queue.wait_ms': record.queueWaitMs,
        },
      },
      ROOT_CONTEXT,
    );
    if (record.status === 'failed') request.setStatus({ code: SpanStatusCode.ERROR });

    const parent = trace.setSpan(ROOT_CONTEXT, request);
    for (const attempt of record.attempts) {
      const attemptStartedAt = attempt.startedAt.getTime();
      if (attempt.status === 'skipped') {
        // An event and not a span: the provider was never called.
        request.addEvent('provider skipped', providerAttributes(attempt), attemptStartedAt);
        continue;
      }
      const call = this.#tracer.startSpan(
        `${OPERATION} ${attempt.model}`,
        { kind: SpanKind.CLIENT, startTime: attemptStartedAt, attributes: callAttributes(attempt) },
        parent,
      );
      if (attempt.status === 'error') call.setStatus({ code: SpanStatusCode.ERROR });
      call.end(attemptStartedAt + attempt.latencyMs);
    }
    request.end(startedAt + record.queueWaitMs + record.latencyMs);
  }

  #recordMetrics(record: RequestRecord): void {
    this.#requestDuration.record((record.queueWaitMs + record.latencyMs) / 1000, {
      'llm_gateway.request.status': record.status,
    });
    for (const attempt of record.attempts) {
      const attributes = providerAttributes(attempt);
      if (attempt.status === 'skipped') {
        this.#skippedAttempts.add(1, attributes);
        continue;
      }
      this.#operationDuration.record(attempt.latencyMs / 1000, { ...attributes, ...errorAttributes(attempt) });
      // Unknown usage is left out. Recording 0 would claim that the call was free.
      if (attempt.inputTokens !== null) {
        this.#tokenUsage.record(attempt.inputTokens, { ...attributes, 'gen_ai.token.type': 'input' });
      }
      if (attempt.outputTokens !== null) {
        this.#tokenUsage.record(attempt.outputTokens, { ...attributes, 'gen_ai.token.type': 'output' });
      }
    }
  }
}

/** Few distinct values, so these are safe as metric labels. A request id is not. */
function providerAttributes({ provider, model }: Attempt): Attributes {
  return {
    'gen_ai.operation.name': OPERATION,
    'gen_ai.provider.name': PROVIDER_NAMES[provider] ?? provider,
    'gen_ai.request.model': model,
  };
}

function errorAttributes({ errorType }: Attempt): Attributes {
  return errorType === null ? {} : { 'error.type': errorType };
}

function callAttributes(attempt: Attempt): Attributes {
  const { inputTokens, outputTokens, finishReason, httpStatus } = attempt;
  return {
    ...providerAttributes(attempt),
    ...errorAttributes(attempt),
    ...(httpStatus !== null && { 'http.response.status_code': httpStatus }),
    ...(inputTokens !== null && { 'gen_ai.usage.input_tokens': inputTokens }),
    ...(outputTokens !== null && { 'gen_ai.usage.output_tokens': outputTokens }),
    ...(finishReason !== null && { 'gen_ai.response.finish_reasons': [finishReason] }),
  };
}
