-- Every called attempt must be counted exactly once, as a success, a rate limit or an error.
with summary as (
  select
    sum(attempts) as attempts,
    sum(successes + rate_limited + provider_errors) as classified,
    count(*) as summary_rows,
    count(distinct concat(provider, '|', model)) as pairs
  from {{ ref('provider_summary') }}
),

facts as (
  select count(*) as attempts
  from {{ ref('fct_attempts') }}
  where was_called
)

select summary.*, facts.attempts as called_attempts
from summary
cross join facts
where
  summary.attempts != facts.attempts
  or summary.classified != facts.attempts
  or summary.summary_rows != summary.pairs
