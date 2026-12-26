# Load test results

**This measures our own code path with mock providers and injected failures. It is not real traffic, and it says nothing about real providers.**

Three rounds of four scenarios ran on 2026-12-26. Every request asks the gateway for one answer. The scenarios differ only in how often the first provider fails and in what the gateway does about it.

| Scenario | Providers | Circuit breaker |
|---|---|---|
| A: baseline | three healthy mocks | on, never triggered |
| B: one flaky provider, no failover | one mock that fails 30% of calls | off |
| C: failover on, breaker off | the flaky mock first, then two healthy ones | off |
| D: failover on, breaker on | same as C | opens after 3 failures in a row, retries after 30 s |

## Headline numbers

- Success rate without and with failover: **70.0% and 100.0%** (B and C).
- p95 overhead of failover: **58.9 ms** (C minus A).
- p95 overhead of failover with the breaker on: **-1.1 ms** (D minus A).

## Median per scenario, with the range across rounds

| Scenario | Requests | Requests/s | Success rate | Used failover | Breaker skipped | p50 ms | p95 ms | p99 ms |
| --- | --: | --: | --: | --: | --: | --: | --: | --: |
| A | 18937 (18549 to 18939) | 315.3 (308.8 to 315.4) | 1.0000 (1.0000 to 1.0000) | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) | 62.6 (62.5 to 62.9) | 72.8 (72.8 to 75.3) | 93.3 (86.1 to 131.6) |
| B | 19113 (18914 to 19236) | 318.2 (314.9 to 320.3) | 0.7000 (0.6975 to 0.7043) | 0.0000 (0.0000 to 0.0000) | 0.0000 (0.0000 to 0.0000) | 62.3 (62.3 to 62.6) | 72.2 (71.7 to 72.7) | 79.9 (77.9 to 87.7) |
| C | 14784 (14662 to 14941) | 245.9 (243.9 to 248.5) | 1.0000 (1.0000 to 1.0000) | 0.3017 (0.2944 to 0.3021) | 0.0000 (0.0000 to 0.0000) | 67.0 (66.7 to 67.0) | 131.7 (131.3 to 132.1) | 139.5 (138.6 to 141.5) |
| D | 19150 (18612 to 19261) | 318.9 (309.8 to 320.7) | 1.0000 (1.0000 to 1.0000) | 0.9935 (0.9909 to 0.9962) | 0.9915 (0.9872 to 0.9945) | 62.3 (62.1 to 63.0) | 71.7 (71.5 to 75.0) | 80.7 (79.3 to 122.5) |

## Every round

| Scenario | Round | Requests | Requests/s | Success rate | Used failover | Breaker skipped | p50 ms | p95 ms | p99 ms | By HTTP status |
| --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| A | 1 | 18939 | 315.4 | 1.0000 | 0.0000 | 0.0000 | 62.5 | 72.8 | 93.3 | 200: 18939 |
| A | 2 | 18549 | 308.8 | 1.0000 | 0.0000 | 0.0000 | 62.9 | 75.3 | 131.6 | 200: 18549 |
| A | 3 | 18937 | 315.3 | 1.0000 | 0.0000 | 0.0000 | 62.6 | 72.8 | 86.1 | 200: 18937 |
| B | 1 | 19113 | 318.2 | 0.7000 | 0.0000 | 0.0000 | 62.3 | 72.2 | 79.9 | 200: 13379, 502: 5734 |
| B | 2 | 18914 | 314.9 | 0.7043 | 0.0000 | 0.0000 | 62.6 | 72.7 | 87.7 | 200: 13322, 502: 5592 |
| B | 3 | 19236 | 320.3 | 0.6975 | 0.0000 | 0.0000 | 62.3 | 71.7 | 77.9 | 200: 13418, 502: 5818 |
| C | 1 | 14784 | 245.9 | 1.0000 | 0.3021 | 0.0000 | 67.0 | 131.7 | 139.5 | 200: 14784 |
| C | 2 | 14941 | 248.5 | 1.0000 | 0.2944 | 0.0000 | 66.7 | 131.3 | 138.6 | 200: 14941 |
| C | 3 | 14662 | 243.9 | 1.0000 | 0.3017 | 0.0000 | 67.0 | 132.1 | 141.5 | 200: 14662 |
| D | 1 | 19261 | 320.7 | 1.0000 | 0.9962 | 0.9945 | 62.1 | 71.5 | 79.3 | 200: 19261 |
| D | 2 | 19150 | 318.9 | 1.0000 | 0.9935 | 0.9915 | 62.3 | 71.7 | 80.7 | 200: 19150 |
| D | 3 | 18612 | 309.8 | 1.0000 | 0.9909 | 0.9872 | 63.0 | 75.0 | 122.5 | 200: 18612 |

"Used failover" is the share of successful requests with more than one attempt. "Breaker skipped" is the part of it where an open breaker skipped a provider without calling it. Latency is measured by the client and covers all requests, including failed ones.

## What the numbers say

- **Failover hides the failures of one provider.** Without it, callers saw the 30% failure rate of the flaky mock. With it, every request got an answer.
- **Failover alone costs time.** About 30% of requests in C waited for a failed call of about 60 ms and then for a second call.
- **The breaker removes most of that cost.** In D it skipped the flaky provider for about 99% of requests. The p95 difference between D and A is smaller than the spread between rounds of A, so it is noise and not a speedup.
- **The breaker also skips calls that would have worked.** The flaky mock answers 70% of its calls, but in D it received almost none. That is acceptable here because the other providers are healthy.

## Setup

- **Load**: 20 workers for 60 s per scenario. Each worker sends its next request after it has received the previous answer. This is a closed loop, so the test does not find the maximum throughput.
- **Mock latency**: 50 ms plus 0 to 20 ms of random jitter. A failed call takes as long as a successful one. Real timeouts are much slower, so real failover would cost more.
- **Queue**: 64 concurrent requests and no effective limit per minute, so requests did not wait for the queue.
- **Failures**: each round uses its own random seed. The four scenarios of a round share that seed.
- **Server**: a new process for each scenario. Every request is written to a local MongoDB 8 container.
- **Machine**: Apple M2 with 8 cores and 8 GB, macOS, Node 26.15.1. Client, server and database share this machine. Unrelated containers were running, with a load average of about 7.

Each file in [`loadtest/`](loadtest/) holds the full settings and numbers of one round.

## Reproduce

Run from `backend/`, with MongoDB running. The suite writes about 215,000 records to the database `llm_obs_loadtest`.

```bash
LOADTEST_MONGODB_URI=mongodb://127.0.0.1:27018 caffeinate -i npm run loadtest:suite
```

Rebuild the tables from the stored files without running a test:

```bash
npm run loadtest:suite -- --report-only
```
