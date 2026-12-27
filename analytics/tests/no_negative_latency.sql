select request_id, latency_ms, queue_wait_ms
from {{ ref('stg_requests') }}
where latency_ms < 0 or queue_wait_ms < 0

union all

select request_id, latency_ms, null as queue_wait_ms
from {{ ref('stg_attempts') }}
where latency_ms < 0
