# Load test results

**This measures our own code path with mock providers and injected failures. It is not real traffic, and it says nothing about real providers.**

Three rounds of four scenarios ran on 2026-12-28, at commit `905d944`. Every request asks the gateway for one answer. The scenarios differ only in how often the first provider fails and in what the gateway does about it.

| Scenario | Providers | Circuit breaker |
|---|---|---|
| A: baseline | three healthy mocks | on, never triggered |
| B: one flaky provider, no failover | one mock that fails 30% of calls | off |
| C: failover on, breaker off | the flaky mock first, then two healthy ones | off |
| D: failover on, breaker on | same as C | opens after 3 failures in a row, retries after 30 s |

## Headline numbers

- Success rate without and with failover: **70.0% and 100.0%** (B and C).
- p95 overhead of failover: **60.1 ms** (C minus A).
- p95 overhead of failover with the breaker on: **0.9 ms** (D minus A).

## Median per scenario, with the range across rounds

| Scenario | Requests | Requests/s | Success rate | Used failover | Breaker skipped | p50 ms | p95 ms | p99 ms |
| --- | --: | --: | --: | --: | --: | --: | --: | --: |
| A | 18506 (18462 to 18554) | 308.1 (307.4 to 308.9) | 1.0000 (1.0000 to 1.0000) | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) | 64.5 (64.5 to 64.7) | 74.7 (74.1 to 75.0) | 82.4 (81.3 to 86.4) |
| B | 18519 (18212 to 18591) | 308.3 (303.2 to 309.5) | 0.6995 (0.6971 to 0.7045) | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) | 64.6 (64.3 to 64.8) | 74.7 (74.2 to 77.1) | 82.2 (81.4 to 115.8) |
| C | 14229 (14202 to 14461) | 236.7 (236.3 to 240.6) | 1.0000 (1.0000 to 1.0000) | 0.3016 (0.2942 to 0.3030) | 0.0000 (0.0000 to 0.0000) | 69.3 (69.0 to 69.6) | 134.8 (134.5 to 135.5) | 150.5 (142.4 to 151.5) |
| D | 18263 (17941 to 18408) | 304.0 (298.7 to 306.4) | 1.0000 (1.0000 to 1.0000) | 0.9933 (0.9923 to 0.9952) | 0.9905 (0.9899 to 0.9930) | 64.8 (64.8 to 64.8) | 75.6 (75.0 to 78.5) | 108.3 (87.2 to 131.8) |

## Every round

| Scenario | Round | Requests | Requests/s | Success rate | Used failover | Breaker skipped | p50 ms | p95 ms | p99 ms | By HTTP status |
| --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| A | 1 | 18506 | 308.1 | 1.0000 | 0.0000 | 0.0000 | 64.5 | 74.7 | 82.4 | 200: 18506 |
| A | 2 | 18462 | 307.4 | 1.0000 | 0.0000 | 0.0000 | 64.7 | 75.0 | 86.4 | 200: 18462 |
| A | 3 | 18554 | 308.9 | 1.0000 | 0.0000 | 0.0000 | 64.5 | 74.1 | 81.3 | 200: 18554 |
| B | 1 | 18519 | 308.3 | 0.6995 | 0.0000 | 0.0000 | 64.6 | 74.7 | 82.2 | 200: 12954, 502: 5565 |
| B | 2 | 18212 | 303.2 | 0.7045 | 0.0000 | 0.0000 | 64.8 | 77.1 | 115.8 | 200: 12831, 502: 5381 |
| B | 3 | 18591 | 309.5 | 0.6971 | 0.0000 | 0.0000 | 64.3 | 74.2 | 81.4 | 200: 12960, 502: 5631 |
| C | 1 | 14229 | 236.7 | 1.0000 | 0.3030 | 0.0000 | 69.3 | 134.8 | 151.5 | 200: 14229 |
| C | 2 | 14461 | 240.6 | 1.0000 | 0.2942 | 0.0000 | 69.0 | 134.5 | 142.4 | 200: 14461 |
| C | 3 | 14202 | 236.3 | 1.0000 | 0.3016 | 0.0000 | 69.6 | 135.5 | 150.5 | 200: 14202 |
| D | 1 | 17941 | 298.7 | 1.0000 | 0.9952 | 0.9930 | 64.8 | 78.5 | 131.8 | 200: 17941 |
| D | 2 | 18263 | 304.0 | 1.0000 | 0.9923 | 0.9899 | 64.8 | 75.6 | 108.3 | 200: 18263 |
| D | 3 | 18408 | 306.4 | 1.0000 | 0.9933 | 0.9905 | 64.8 | 75.0 | 87.2 | 200: 18408 |

"Used failover" is the share of successful requests with more than one attempt. "Breaker skipped" is the part of it where an open breaker skipped a provider without calling it. Latency is measured by the client and covers all requests, including failed ones.

## What the numbers say

- **Failover hides the failures of one provider.** Without it, callers saw the 30% failure rate of the flaky mock. With it, every request got an answer.
- **Failover alone costs time.** About 30% of requests in C waited for a failed call of about 60 ms and then for a second call.
- **The breaker removes most of that cost.** In D it skipped the flaky provider for about 99% of requests. p95 in D was 0.9 ms above A, and the rounds of A also differ by 0.9 ms, so the test cannot tell this difference from noise.
- **The breaker also skips calls that would have worked.** The flaky mock answers 70% of its calls, but in D it received almost none. That is acceptable here because the other providers are healthy.

## Setup

- **Load**: 20 workers for 60 s per scenario. Each worker sends its next request after it has received the previous answer. This is a closed loop, so the test does not find the maximum throughput.
- **Mock latency**: 50 ms plus 0 to 20 ms of random jitter. A failed call takes as long as a successful one. Real timeouts are much slower, so real failover would cost more.
- **Queue**: 64 concurrent requests and no effective limit per minute, so requests did not wait for the queue.
- **Failures**: each round uses its own random seed. The four scenarios of a round share that seed.
- **Server**: a new process for each scenario. Every request is written to a local MongoDB 8 container.
- **Machine**: Apple M2 with 8 cores and 8 GB, macOS, Node 26.15.1. Client, server and database share this machine. It ran on battery (77% at the start, 73% at the end) with low power mode off, and did not sleep. The load average was 11.0 at the start and 6.4 at the end. No other containers were running, and Redis and OpenTelemetry were off. The load test database already held 222,278 records.

Each file in [`loadtest/`](loadtest/) holds the full settings and numbers of one round.

## Reproduce

Run from `backend/`, with MongoDB running. The suite writes more than 200,000 records to the database `llm_obs_loadtest`.

```bash
LOADTEST_MONGODB_URI=mongodb://127.0.0.1:27018 caffeinate -i npm run loadtest:suite
```

Rebuild the tables from the stored files without running a test:

```bash
npm run loadtest:suite -- --report-only
```
