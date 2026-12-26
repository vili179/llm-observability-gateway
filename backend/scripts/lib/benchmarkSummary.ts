import { percentile } from '../../src/store/requestStore.ts';
import type { Attempt, RequestRecord } from '../../src/types.ts';

export interface SummaryRow {
  provider: string;
  model: string;
  n: number;
  ok: number;
  rateLimited: number;
  otherErrors: number;
  /** Null when every call was rate limited, because nothing is left to judge. */
  errorRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  avgInputTokens: number | null;
  avgOutputTokens: number | null;
}

/** Grouped by model as well as provider, so a model change can never blend two samples. */
export function summarize(records: readonly RequestRecord[]): SummaryRow[] {
  const attempts = records.flatMap((record) => record.attempts);
  const groups = Map.groupBy(attempts, ({ provider, model }) => JSON.stringify([provider, model]));
  return [...groups.values()]
    .map(summarizeGroup)
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
}

function summarizeGroup(attempts: Attempt[]): SummaryRow {
  const [{ provider, model }] = attempts as [Attempt, ...Attempt[]];
  const successes = attempts.filter(({ status }) => status === 'success');
  const rateLimited = attempts.filter(({ errorType }) => errorType === 'rate_limited').length;
  const otherErrors = attempts.length - successes.length - rateLimited;
  const judged = attempts.length - rateLimited;
  // A fast rejection or a timeout says nothing about how long an answer takes.
  const latencies = successes.map(({ latencyMs }) => latencyMs);

  return {
    provider,
    model,
    n: attempts.length,
    ok: successes.length,
    rateLimited,
    otherErrors,
    errorRate: judged === 0 ? null : otherErrors / judged,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    avgInputTokens: averageKnown(successes.map(({ inputTokens }) => inputTokens)),
    avgOutputTokens: averageKnown(successes.map(({ outputTokens }) => outputTokens)),
  };
}

/** Skips unknown usage. Counting it as zero would understate the average. */
function averageKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value) => value !== null);
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0) / known.length;
}

export function renderSummary(records: readonly RequestRecord[]): string {
  if (records.length === 0) return 'No benchmark records found.';
  const runIds = [...new Set(records.map(({ runId }) => runId ?? '(none)'))].sort();
  const rows = summarize(records).map((row) => [
    row.provider,
    row.model,
    row.n,
    row.ok,
    row.rateLimited,
    row.otherErrors,
    row.errorRate === null ? 'n/a' : `${(row.errorRate * 100).toFixed(1)}%`,
    format(row.p50Ms),
    format(row.p95Ms),
    format(row.avgInputTokens, 1),
    format(row.avgOutputTokens, 1),
  ]);

  return [
    `Sample: ${records.length} calls, run ids: ${runIds.join(', ')}.`,
    '',
    '| Provider | Model | n | ok | Rate-limited | Other errors | Error rate excl. rate limits | p50 ms | p95 ms | Avg input tokens | Avg output tokens |',
    '|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|',
    ...rows.map((cells) => `| ${cells.join(' | ')} |`),
    '',
    'Latency and tokens cover successful attempts only. Percentiles use the nearest rank.',
    'Rate limits reflect our quota or upstream throttling, not answer quality, so they are counted separately.',
  ].join('\n');
}

const format = (value: number | null, digits = 0) => (value === null ? 'n/a' : value.toFixed(digits));
