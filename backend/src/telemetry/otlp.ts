import { DiagConsoleLogger, DiagLogLevel, diag } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import type { RequestRecord } from '../types.ts';
import { RecordTelemetry } from './recordTelemetry.ts';

const SCOPE = 'llm-observability-gateway';
const METRIC_INTERVAL_MS = 10_000;
/** Also the longest that an unreachable collector can delay a shutdown. */
const EXPORT_TIMEOUT_MS = 2_000;

export interface Telemetry {
  observe: (record: RequestRecord) => void;
  /** Sends what is still buffered. Never rejects: losing telemetry must not fail a shutdown. */
  close: () => Promise<void>;
}

/**
 * Exports over OTLP, so the choice of backend stays outside the code. The providers are not
 * registered globally, because nothing else in this process should start to emit telemetry.
 * Exports run in the background: a collector that is down costs telemetry, never an answer.
 */
export function startTelemetry(endpoint: string): Telemetry {
  diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.ERROR);

  const base = endpoint.replace(/\/+$/, '');
  const resource = resourceFromAttributes({
    'service.name': 'llm-gateway',
    // Tells the instances apart: their counters would otherwise overwrite each other.
    'service.instance.id': randomUUID(),
  });
  const tracerProvider = new TracerProvider({
    resource,
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ url: `${base}/v1/traces`, timeoutMillis: EXPORT_TIMEOUT_MS }),
        exportTimeoutMillis: EXPORT_TIMEOUT_MS,
      }),
    ],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics`, timeoutMillis: EXPORT_TIMEOUT_MS }),
        exportIntervalMillis: METRIC_INTERVAL_MS,
        exportTimeoutMillis: EXPORT_TIMEOUT_MS,
      }),
    ],
  });
  const telemetry = new RecordTelemetry(tracerProvider.getTracer(SCOPE), meterProvider.getMeter(SCOPE));

  return {
    observe: (record) => telemetry.observe(record),
    close: async () => {
      await Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()]);
    },
  };
}
