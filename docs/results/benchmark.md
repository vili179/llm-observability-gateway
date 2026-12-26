# Benchmark results

**Partial result: day 1 of 3.** Days 2 and 3 are planned for 2026-12-27 and 2026-12-28. Read [the method](benchmark-method.md) before you compare providers: each one runs a different model.

Sample: 105 calls, run ids: 2026-12-26.

| Provider | Model | n | ok | Rate-limited | Other errors | Error rate excl. rate limits | p50 ms | p95 ms | Avg input tokens | Avg output tokens |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| gemini | gemini-3.5-flash-lite | 35 | 35 | 0 | 0 | 0.0% | 664 | 3151 | 30.8 | 9.2 |
| groq | openai/gpt-oss-20b | 35 | 35 | 0 | 0 | 0.0% | 385 | 790 | 99.9 | 87.9 |
| openrouter | nvidia/nemotron-3.5-lightning:free | 35 | 34 | 0 | 1 | 2.9% | 4891 | 10413 | 46.3 | 329.4 |

Latency and tokens cover successful attempts only. Percentiles use the nearest rank.
Rate limits reflect our quota or upstream throttling, not answer quality, so they are counted separately.

## Calls without an answer

| Run | Prompt | Provider | Error type | Detail |
|---|---|---|---|---|
| 2026-12-26 | extract-06 | openrouter | `invalid_response` | HTTP 200 with empty content, `finish_reason: length`: the model used all 1024 output tokens before it gave an answer |

The limit stays at 1024 on all three days, because changing it now would mix two setups in one sample.
