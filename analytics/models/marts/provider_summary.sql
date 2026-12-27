{% set z = 1.959964 %} {# the 97.5th percentile of the normal distribution, for a 95% interval #}

with counts as (
  select
    provider,
    model,
    count(*) as attempts,
    countif(is_success) as successes,
    countif(is_rate_limited) as rate_limited,
    countif(is_provider_error) as provider_errors,
    -- Rate-limited calls say nothing about how reliable the provider is, so they are not judged.
    countif(is_success) + countif(is_provider_error) as judged_attempts,
    count(distinct run_id) as days_sampled,
    count(distinct prompt_id) as prompts_sampled,
    -- Successes only: a fast rejection or a timeout is not the time an answer takes.
    approx_quantiles(if(is_success, latency_ms, null), 100 ignore nulls)[safe_offset(50)] as p50_latency_ms,
    approx_quantiles(if(is_success, latency_ms, null), 100 ignore nulls)[safe_offset(95)] as p95_latency_ms,
    avg(if(is_success, input_tokens, null)) as avg_input_tokens,
    avg(if(is_success, output_tokens, null)) as avg_output_tokens,
    avg(list_cost_usd) * 1000 as list_cost_usd_per_1000_requests
  from {{ ref('fct_attempts') }}
  where was_called
  group by provider, model
),

rates as (
  select
    *,
    safe_divide(provider_errors, judged_attempts) as error_rate
  from counts
),

-- Wilson score interval. Unlike the textbook normal interval, it stays useful for small samples
-- and for a rate of 0, where the normal interval would shrink to nothing.
wilson as (
  select
    *,
    safe_divide(
      error_rate + safe_divide({{ z * z }}, 2 * judged_attempts),
      1 + safe_divide({{ z * z }}, judged_attempts)
    ) as center,
    safe_divide(
      {{ z }} * sqrt(
        safe_divide(error_rate * (1 - error_rate), judged_attempts)
        + safe_divide({{ z * z }}, 4 * judged_attempts * judged_attempts)
      ),
      1 + safe_divide({{ z * z }}, judged_attempts)
    ) as half_width
  from rates
)

select
  provider,
  model,
  attempts,
  successes,
  rate_limited,
  provider_errors,
  judged_attempts,
  days_sampled,
  prompts_sampled,
  p50_latency_ms,
  p95_latency_ms,
  avg_input_tokens,
  avg_output_tokens,
  list_cost_usd_per_1000_requests,
  error_rate,
  -- Clamped, because rounding can push a bound just outside [0, 1] when the rate is 0 or 1.
  if(judged_attempts = 0, null, greatest(0, center - half_width)) as error_rate_low,
  if(judged_attempts = 0, null, least(1, center + half_width)) as error_rate_high
from wilson
