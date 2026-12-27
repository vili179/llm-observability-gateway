# Benchmark method

The benchmark sends the same 35 short prompts to three providers on three days: 2026-12-26, 2026-12-27 and 2026-12-28. The date is the run id.

## Setup, fixed before day 1

| Setting | Value |
|---|---|
| Groq model | `openai/gpt-oss-20b` |
| Gemini model | `gemini-3.5-flash-lite` |
| OpenRouter model | `nvidia/nemotron-3.5-lightning:free` |
| Prompts | [`backend/benchmark/prompts.json`](../../backend/benchmark/prompts.json): 7 each of factual, summarize, classify, extract and reason |
| Temperature | 0 |
| Max output tokens | 1024 |
| Timeout per call | 15 s |
| Wait between prompts | 13 s |

**Why this OpenRouter model.** The model configured before, `google/gemma-4-31b-it:free`, returned HTTP 429 on all five tries on 2026-12-26. Nemotron was the first replacement tried, and it answered four out of four test calls. It is a text model from an established lab, and its reasoning is optional according to OpenRouter's model list.

**Why 1024 tokens.** Reasoning tokens count toward the output limit. In the test calls Nemotron used up to 386 output tokens for a one-sentence answer, which left little room under the default of 512.

## How a run works

- Calls run one at a time, so they do not compete with each other for the machine or the network.
- Each call names exactly one provider. Failover would replace the failure we want to measure.
- A failed call is stored and never retried. The circuit breaker is disabled, because a skipped call measures nothing.
- After two rate limits in a row, a provider gets no more calls in that run. Its remaining prompts are missing from the sample, so `n` can be below 35.
- A run can be interrupted. The same command continues it and skips every prompt and provider pair that is already stored. Only a call in progress at that moment is sent again.
- Test calls made while choosing the settings are not part of the results.

- The provider code was not changed between the three days. Fixes found in review were applied after the last run.

## Daily command

Run from `backend/`, with the provider keys in `.env` and MongoDB running. Change only the run id.

```bash
PROVIDER_MODE=real PROVIDER_ORDER=groq,gemini,openrouter GROQ_MODEL=openai/gpt-oss-20b GEMINI_MODEL=gemini-3.5-flash-lite OPENROUTER_MODEL=nvidia/nemotron-3.5-lightning:free MAX_OUTPUT_TOKENS=1024 ATTEMPT_TIMEOUT_MS=15000 caffeinate -i npm run benchmark -- --run 2026-12-26
```

The summary of all stored days:

```bash
npm run benchmark -- --summary
```

## What it can show

- Latency, error rate and rate limiting of these three provider and model pairs, as one client saw them during these runs.

## What it cannot show

- **Which provider is faster in general.** Each provider runs a different model, so provider and model effects cannot be separated.
- **Paid-tier performance.** The Groq and OpenRouter calls use free tiers, which may be throttled or given lower priority. The tier of the Gemini project was [not verified].
- **Other places or times.** All calls come from one laptop (Apple M2, 8 GB, macOS) on one network in the US Central time zone, once a day for three days. Latency includes that network.
- **Reliable tail latency.** With at most 35 calls per provider and day, p95 rests on the two slowest calls of a day.
- **Answer quality.** Answers are stored but not graded. "ok" means that the provider returned text.
- **Truncated answers.** These runs did not record why a model stopped. The gateway stores the finish reason since then. An output token count of 1024 would be the only hint.
- **Behavior under load.** Calls are sequential. This is synthetic traffic, not real usage.

Costs stored with the records are estimates at paid list prices from [`backend/config/prices.json`](../../backend/config/prices.json). They are not amounts that were billed.
