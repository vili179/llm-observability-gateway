-- The benchmark pins each request to one provider. More or fewer attempts would mean that failover
-- ran, or that a request was stored without its attempt.
select
  requests.request_id,
  count(attempts.attempt_id) as attempt_count
from {{ ref('stg_requests') }} as requests
left join {{ ref('stg_attempts') }} as attempts on requests.request_id = attempts.request_id
group by requests.request_id
having attempt_count != 1
