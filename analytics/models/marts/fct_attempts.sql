with attempts as (
  select * from {{ ref('stg_attempts') }}
),

requests as (
  select * from {{ ref('stg_requests') }}
),

prompts as (
  select * from {{ ref('prompts') }}
),

list_prices as (
  select * from {{ ref('list_prices') }}
)

select
  attempts.attempt_id,
  attempts.request_id,
  requests.run_id,
  requests.prompt_id,
  prompts.category as prompt_category,
  requests.created_at as requested_at,
  attempts.attempt_index,
  attempts.provider,
  attempts.model,
  attempts.status,
  attempts.error_type,
  attempts.http_status,
  attempts.latency_ms,
  attempts.input_tokens,
  attempts.output_tokens,
  attempts.status != 'skipped' as was_called,
  attempts.status = 'success' as is_success,
  coalesce(attempts.error_type = 'rate_limited', false) as is_rate_limited,
  -- Rate limits reflect our quota or upstream throttling, so they are kept apart.
  attempts.status = 'error' and coalesce(attempts.error_type != 'rate_limited', true) as is_provider_error,
  -- Null when the usage or the price is unknown, because 0 would read as "free".
  (
    attempts.input_tokens * list_prices.input_usd_per_mtok
    + attempts.output_tokens * list_prices.output_usd_per_mtok
  ) / 1000000 as list_cost_usd,
  attempts.recorded_cost_usd
from attempts
inner join requests on attempts.request_id = requests.request_id
-- Left joins, so that an unknown prompt or model shows up as a null instead of a missing row.
left join prompts on requests.prompt_id = prompts.prompt_id
left join list_prices
  on attempts.provider = list_prices.provider
  and attempts.model = list_prices.model
