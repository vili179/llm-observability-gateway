-- The tolerance absorbs rounding: with a rate of 0, the lower bound can come out as 1e-17.
select provider, model, judged_attempts, error_rate, error_rate_low, error_rate_high
from {{ ref('provider_summary') }}
where
  if(
    judged_attempts = 0,
    error_rate is not null or error_rate_low is not null or error_rate_high is not null,
    error_rate is null
    or error_rate_low is null
    or error_rate_high is null
    or error_rate_low < 0
    or error_rate_high > 1
    or error_rate < error_rate_low - 1e-9
    or error_rate > error_rate_high + 1e-9
  )
