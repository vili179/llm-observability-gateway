# Documented request limits

Checked on 2026-12-26. RPM and RPD are requests per minute and per day. TPM and TPD are tokens per minute and per day.

| Provider | Model | RPM | RPD | TPM | TPD | Source |
|---|---|--:|--:|--:|--:|---|
| Groq, free plan | `openai/gpt-oss-20b` | 10 | 100 | 8,000 | 200,000 | [Groq rate limits](https://console.groq.com/docs/rate-limits) |
| Gemini, tier [not verified] | `gemini-3.5-flash-lite` | [not verified] | [not verified] | [not verified] | [not verified] | [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) |
| OpenRouter, free models | `nvidia/nemotron-3.5-lightning:free` | 20 | 50 | not listed | not listed | [OpenRouter limits](https://openrouter.ai/docs/api/reference/limits) |

- **Groq**: the API confirmed two of these values in its response headers: 100 requests per day and 8,000 tokens per minute.
- **Gemini**: the documentation refers to Google AI Studio for the limits of this model, and those pages need a sign-in.
- **OpenRouter**: these limits apply to accounts that have bought fewer than 10 credits. With at least 10 credits, the daily limit is 1,000. The provider behind a free model can also throttle requests before these limits are reached.

One benchmark day needs 35 requests per provider, at no more than about 5 per minute.
