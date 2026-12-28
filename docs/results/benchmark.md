# Benchmark results

**305 of 315 calls to three real providers returned an answer.** Read [the method](benchmark-method.md) before you compare providers: each one runs a different model.

Sample: 315 calls, run ids: 2026-12-26, 2026-12-27, 2026-12-28. The [raw records](../../analytics/data/benchmark_requests.ndjson) hold measurements only, no prompts and no answers.

| Provider | Model | n | ok | Rate-limited | Other errors | Error rate excl. rate limits | 95% interval | p50 ms | p95 ms | Avg input tokens | Avg output tokens |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| gemini | gemini-3.5-flash-lite | 105 | 102 | 0 | 3 | 2.9% | 1.0% to 8.1% | 767 | 3829 | 30.9 | 9.6 |
| groq | openai/gpt-oss-20b | 105 | 105 | 0 | 0 | 0.0% | 0.0% to 3.5% | 397 | 790 | 99.9 | 91.2 |
| openrouter | nvidia/nemotron-3.5-lightning:free | 105 | 98 | 0 | 7 | 6.7% | 3.3% to 13.1% | 5118 | 12376 | 46.2 | 328.1 |

Latency and tokens cover successful attempts only. Percentiles use the nearest rank. The intervals are Wilson score intervals. They treat the calls as independent, but the same 35 prompts were repeated each day, so the true uncertainty is larger.
Rate limits reflect our quota or upstream throttling, not answer quality, so they are counted separately.

## By day

Each cell has the values for 2026-12-26, 2026-12-27 and 2026-12-28. Every day has 35 calls per provider.

| Provider | ok | p50 ms | p95 ms |
|---|--:|--:|--:|
| gemini | 35, 34, 33 | 664, 1119, 810 | 3151, 3829, 6927 |
| groq | 35, 35, 35 | 385, 356, 492 | 790, 584, 1380 |
| openrouter | 34, 34, 30 | 4891, 4816, 6850 | 10413, 11521, 12846 |

Day 3 had seven of the ten failures and the highest p95 for all three providers. The laptop ran on battery that day, from 95% to 90%, with low power mode off. The data cannot show whether the laptop, the network or the providers caused the difference.

## Calls without an answer

| Run | Prompt | Provider | Error type | Detail |
|---|---|---|---|---|
| 2026-12-26 | extract-06 | openrouter | `invalid_response` | HTTP 200 with empty content, `finish_reason: length`: the model used all 1024 output tokens before it gave an answer |
| 2026-12-27 | classify-03 | gemini | `server_error` | HTTP 503 after 240 ms: the provider reported high demand for the model |
| 2026-12-27 | extract-06 | openrouter | `timeout` | no complete answer within the limit of 15 seconds |
| 2026-12-28 | factual-05 | gemini | `server_error` | HTTP 503 after 5746 ms |
| 2026-12-28 | classify-06 | gemini | `server_error` | HTTP 503 after 920 ms |
| 2026-12-28 | summarize-04 | openrouter | `server_error` | HTTP 502 after 348 ms |
| 2026-12-28 | summarize-02, reason-02, extract-06, factual-07 | openrouter | `timeout` | no complete answer within the limit of 15 seconds |

`extract-06` failed on OpenRouter on all three days, and the other two providers answered it every time. The 1024-token limit explains the first failure. The other two hit the time limit first.

The limit stayed at 1024 on all three days, so that the days can be compared.
