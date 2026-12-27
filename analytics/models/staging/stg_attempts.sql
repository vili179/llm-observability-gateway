select
  concat(request.request_id, '-', cast(attempt.attempt_index as string)) as attempt_id,
  request.request_id,
  attempt.attempt_index,
  attempt.provider,
  attempt.model,
  attempt.status,
  attempt.error_type,
  attempt.http_status,
  attempt.latency_ms,
  attempt.input_tokens,
  attempt.output_tokens,
  attempt.cost_usd as recorded_cost_usd
from {{ source('llm_obs_raw', 'benchmark_requests') }} as request
cross join unnest(request.attempts) as attempt
