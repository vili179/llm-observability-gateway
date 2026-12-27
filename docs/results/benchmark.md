# Benchmark results

**Partial result: days 1 and 2 of 3.** Day 3 is planned for 2026-12-28. Read [the method](benchmark-method.md) before you compare providers: each one runs a different model.

Sample: 210 calls, run ids: 2026-12-26, 2026-12-27.

| Provider | Model | n | ok | Rate-limited | Other errors | Error rate excl. rate limits | p50 ms | p95 ms | Avg input tokens | Avg output tokens |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| gemini | gemini-3.5-flash-lite | 70 | 69 | 0 | 1 | 1.4% | 763 | 3151 | 30.8 | 9.4 |
| groq | openai/gpt-oss-20b | 70 | 70 | 0 | 0 | 0.0% | 363 | 739 | 99.9 | 89.2 |
| openrouter | nvidia/nemotron-3.5-lightning:free | 70 | 68 | 0 | 2 | 2.9% | 4830 | 11497 | 46.3 | 328.1 |

Latency and tokens cover successful attempts only. Percentiles use the nearest rank.
Rate limits reflect our quota or upstream throttling, not answer quality, so they are counted separately.

## By day

Each cell has the values for 2026-12-26, then 2026-12-27. Every day has 35 calls per provider.

| Provider | ok | p50 ms | p95 ms |
|---|--:|--:|--:|
| gemini | 35, 34 | 664, 1119 | 3151, 3829 |
| groq | 35, 35 | 385, 356 | 790, 584 |
| openrouter | 34, 34 | 4891, 4816 | 10413, 11521 |

## Calls without an answer

| Run | Prompt | Provider | Error type | Detail |
|---|---|---|---|---|
| 2026-12-26 | extract-06 | openrouter | `invalid_response` | HTTP 200 with empty content, `finish_reason: length`: the model used all 1024 output tokens before it gave an answer |
| 2026-12-27 | classify-03 | gemini | `server_error` | HTTP 503 after 240 ms: the provider reported high demand for the model |
| 2026-12-27 | extract-06 | openrouter | `timeout` | no complete answer within the limit of 15 seconds |

The limit stays at 1024 on all three days, because changing it now would mix two setups in one sample.
