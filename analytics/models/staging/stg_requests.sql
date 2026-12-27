select
  request_id,
  run_id,
  prompt_id,
  created_at,
  status,
  requested_provider,
  queue_wait_ms,
  latency_ms,
  prompt_chars,
  response_chars
from {{ source('llm_obs_raw', 'benchmark_requests') }}
