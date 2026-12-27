import type { AttemptStatus, ErrorType, RequestStatus } from '../types.ts';
import type { StoredRequest } from './requestStore.ts';

export interface WarehouseAttempt {
  attempt_index: number;
  provider: string;
  model: string;
  status: AttemptStatus;
  error_type: ErrorType | null;
  http_status: number | null;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
}

/** One line of the export. Keep it in step with analytics/schema/benchmark_requests.schema.json. */
export interface WarehouseRow {
  request_id: string;
  run_id: string | null;
  prompt_id: string | null;
  created_at: string;
  status: RequestStatus;
  /** Null unless the caller pinned exactly one provider, as the benchmark does. */
  requested_provider: string | null;
  queue_wait_ms: number;
  latency_ms: number;
  prompt_chars: number;
  response_chars: number | null;
  attempts: WarehouseAttempt[];
}

/**
 * Measurements only. Every field is named here instead of being copied with a spread, so text
 * added to a record later cannot reach the warehouse by accident. Provider error messages stay
 * behind too, because a provider may quote the prompt or account details in them.
 */
export function toWarehouseRow(record: StoredRequest): WarehouseRow {
  const { requestedProviders } = record;
  return {
    request_id: record.requestId,
    run_id: record.runId,
    prompt_id: record.promptId,
    created_at: record.createdAt.toISOString(),
    status: record.status,
    requested_provider: requestedProviders?.length === 1 ? (requestedProviders[0] ?? null) : null,
    queue_wait_ms: record.queueWaitMs,
    latency_ms: record.latencyMs,
    prompt_chars: record.prompt.length,
    response_chars: record.response?.length ?? null,
    attempts: record.attempts.map((attempt, index) => ({
      attempt_index: index,
      provider: attempt.provider,
      model: attempt.model,
      status: attempt.status,
      error_type: attempt.errorType,
      http_status: attempt.httpStatus,
      latency_ms: attempt.latencyMs,
      input_tokens: attempt.inputTokens,
      output_tokens: attempt.outputTokens,
      cost_usd: attempt.costUsd,
    })),
  };
}
