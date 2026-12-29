# Design decisions

The [README](../README.md) covers the circuit breaker and the state shared through Redis. These are the other decisions.

**Providers are tried in a configured order.** The version before the rebuild shuffled them for each request. A fixed order makes it predictable which provider answers and what a request costs. The first provider takes all the traffic while it is healthy. Code: [`llmService.ts`](../backend/src/core/llmService.ts).

**The answer survives a failed database write.** The response then carries `persisted: false`, and the server logs the error. Returning a 500 would discard an answer that the provider has already generated. The gateway waits at most 2 seconds for the write, because a frozen database would otherwise delay every answer. The cost is a missing record in the statistics. Code: [`llmService.ts`](../backend/src/core/llmService.ts).

**Traces and metrics come from the stored record.** When a request is finished, its record becomes one OpenTelemetry trace with a span per provider call, plus latency, token and error metrics. The names follow the [GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai), which are still marked as in development and can change. Measuring everything a second time would let Grafana and the dashboard disagree. The cost is that a trace appears only after the request, and that it does not continue the trace of the caller. Prompts, answers and provider error messages are never exported. Code: [`recordTelemetry.ts`](../backend/src/telemetry/recordTelemetry.ts).

**Unknown tokens and costs are `null`, not 0.** A zero would claim that the request was free. The statistics count the requests without a known cost or a complete token count, so a reader can see that the totals are lower bounds. A failed request counts as unknown. Code: [`pricing.ts`](../backend/src/core/pricing.ts).

**Each request is one document with its attempts embedded.** The alternative was a second collection for attempts. One insert writes the whole request, so a crash cannot leave half of it behind. Statistics per provider have to unwind the attempts. Code: [`mongoRequestStore.ts`](../backend/src/store/mongoRequestStore.ts).

**The benchmark calls one provider per request and never retries.** With failover or retries, a second answer would replace the failure that the benchmark should count. Code: [`benchmarkRun.ts`](../backend/scripts/lib/benchmarkRun.ts).
