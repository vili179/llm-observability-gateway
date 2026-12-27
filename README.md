# LLM Observability Gateway

An application that depends on one LLM provider fails whenever that provider fails. This gateway sends the request to the next provider instead.

In a [load test with mock providers](docs/results/loadtest.md), where the first was set to fail 30% of its calls and the backups never to fail, failover raised the success rate from **70.0% to 100.0%** and added **58.9 ms** at p95 with the circuit breaker off. In a [benchmark of three real providers](docs/results/benchmark.md), 104 of 105 calls returned text (partial result, day 1 of 3).

The gateway stores one record per finished request, with every provider attempt, its latency and its error. A React dashboard reads these records and refreshes every 10 seconds.

![Dashboard: request totals, an open circuit breaker on the first of three providers, latency and attempts per provider](docs/images/dashboard.png)

*The dashboard with mock providers and synthetic requests. The first provider failed three times in a row, so its breaker is open.*

## Architecture

```mermaid
flowchart LR
  client[API client] --> http
  dashboard[React dashboard] --> http
  subgraph gateway [Gateway process]
    http[Express API] --> queue[Request queue]
    queue --> service[LLM service]
    service --> breakers[One circuit breaker per provider]
  end
  breakers --> groq[Groq]
  breakers --> gemini[Gemini]
  breakers --> openrouter[OpenRouter]
  service --> mongo[(MongoDB)]
  breakers -. optional shared state .-> redis[(Redis)]
  queue -. optional shared rate limit .-> redis
  http -- lists and statistics --> mongo
  service -. optional traces and metrics .-> otel[OpenTelemetry collector]
```

The providers can be replaced by mocks with a configured latency and failure rate. Tests and the load test use those mocks.

This is one request while the first provider is failing:

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant A as Provider A
  participant B as Provider B
  participant M as MongoDB
  C->>G: POST /api/generate
  alt breaker of A allows the call
    G->>A: prompt
    A-->>G: error or timeout
  else breaker of A is open
    Note over G: attempt recorded as skipped
  end
  G->>B: prompt
  B-->>G: answer
  G->>M: one record with both attempts
  G-->>C: 200 with the answer and both attempts
```

## Decisions

**Providers are tried in a configured order.** The version before the rebuild shuffled them for each request. A fixed order makes it predictable which provider answers and what a request costs. The first provider takes all the traffic while it is healthy. Code: [`llmService.ts`](backend/src/core/llmService.ts).

**An open breaker admits one trial call.** After the cool-down, one request tests the provider and the others skip it. The alternative was to let all waiting requests through. That burst could overload a provider that is just recovering. Code: [`circuitBreaker.ts`](backend/src/core/circuitBreaker.ts).

**Several instances share breaker states and the rate limit through Redis.** Without it, every instance calls a dead provider until its own breaker opens, and each one uses the full rate limit. A [test with two instances](backend/test/integration/redis.test.ts) shows both cases: the second instance makes 3 failing calls without Redis and none with it. Each change of state is a Lua script, because separate reads and writes would let two instances take the only trial call. An instance that dies during its trial loses it after a deadline. Code: [`redisClient.ts`](backend/src/shared/redisClient.ts).

**A Redis outage costs coordination, not answers.** Each instance then uses a breaker of its own and its own rate limit, and `/api/providers` reports `degraded`. The alternative was to refuse requests, which would turn a failure of Redis into a failure of the gateway. While Redis is away, the total rate can reach the limit times the number of instances. A frozen Redis delays one call per second by 250 ms, and the others skip it. Code: [`sharedState.ts`](backend/src/shared/sharedState.ts).

**A failed request returns an error status and is still stored.** The caller gets 502 when every provider failed, or 503 when every breaker is open. The error contains the id of the stored record. The old version [answered 200 and stored nothing](docs/baseline.md), so its error rate could not include these failures. Code: [`app.ts`](backend/src/http/app.ts).

**The answer survives a failed database write.** The response then carries `persisted: false`, and the server logs the error. Returning a 500 would discard an answer that the provider has already generated. The gateway waits at most 2 seconds for the write, because a frozen database would otherwise delay every answer. The cost is a missing record in the statistics. Code: [`llmService.ts`](backend/src/core/llmService.ts).

**Traces and metrics come from the stored record.** When a request is finished, its record becomes one OpenTelemetry trace with a span per provider call, plus latency, token and error metrics. The names follow the [GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai), which are still marked as in development and can change. Measuring everything a second time would let Grafana and the dashboard disagree. The cost is that a trace appears only after the request, and that it does not continue the trace of the caller. Prompts, answers and provider error messages are never exported. Code: [`recordTelemetry.ts`](backend/src/telemetry/recordTelemetry.ts).

**Unknown tokens and costs are `null`, not 0.** A zero would claim that the request was free. The statistics count the requests without a known cost or a complete token count, so a reader can see that the totals are lower bounds. A failed request counts as unknown. Code: [`pricing.ts`](backend/src/core/pricing.ts).

**Each request is one document with its attempts embedded.** The alternative was a second collection for attempts. One insert writes the whole request, so a crash cannot leave half of it behind. Statistics per provider have to unwind the attempts. Code: [`mongoRequestStore.ts`](backend/src/store/mongoRequestStore.ts).

**The benchmark calls one provider per request and never retries.** With failover or retries, a second answer would replace the failure that the benchmark should count. Code: [`benchmarkRun.ts`](backend/scripts/lib/benchmarkRun.ts).

## Results

### Load test: mock providers, injected failures

This test measures the gateway's own code. It contains no real traffic and no real provider. Each value is the median of three rounds of 60 seconds with 20 workers.

| Scenario | Success rate | p95 latency |
|---|--:|--:|
| A: three healthy providers | 100.0% | 72.8 ms |
| B: one provider that fails 30% of calls, no failover | 70.0% | 72.2 ms |
| C: failover on, breaker off | 100.0% | 131.7 ms |
| D: failover on, breaker on | 100.0% | 71.7 ms |

- Failover added 58.9 ms to p95 (C minus A), because the failed call has to finish first.
- With the breaker on, the difference from A was smaller than the variation between rounds.
- A failed mock call takes about 60 ms. A real timeout takes up to 15 seconds, so failover from it costs far more.

Sources: [results and method](docs/results/loadtest.md), [raw files](docs/results/loadtest/), [script](backend/scripts/loadtest-suite.ts).

### Benchmark: real providers, partial result

This is day 1 of 3. The same 35 prompts went to each provider on 2026-12-26.

| Provider | Model | Calls | Answered | p50 latency | p95 latency |
|---|---|--:|--:|--:|--:|
| Groq | `openai/gpt-oss-20b` | 35 | 35 | 385 ms | 790 ms |
| Gemini | `gemini-3.5-flash-lite` | 35 | 35 | 664 ms | 3151 ms |
| OpenRouter | `nvidia/nemotron-3.5-lightning:free` | 35 | 34 | 4891 ms | 10413 ms |

- Each provider ran a different model, so the table does not rank the providers.
- "Answered" means that the provider returned text. Answer quality was not scored.
- The one failure used all 1024 output tokens before it gave an answer.
- Latency covers answered calls only.

Sources: [results](docs/results/benchmark.md), [method](docs/results/benchmark-method.md), [script](backend/scripts/benchmark.ts).

## Run it

You need Docker with Compose. The default setup uses mock providers, so it needs no provider key.

```bash
export API_KEY=$(openssl rand -hex 24) ADMIN_API_KEY=$(openssl rand -hex 24)
docker compose up --build -d --wait
```

Send a prompt from the same shell:

```bash
curl -s http://localhost:8080/api/generate \
  -H "x-api-key: $API_KEY" -H 'content-type: application/json' \
  -d '{"prompt": "Hello"}'
```

Then open <http://localhost:8080>. Without a key, the dashboard shows metadata but no prompts or answers. Enter the value of `API_KEY` there to see them and to send prompts.

Stop the stack and delete its data:

```bash
docker compose down -v
```

To see traces and metrics in Grafana, start the stack with a local collector and open <http://localhost:3001/d/llm-gateway>:

```bash
docker compose -f docker-compose.yml -f compose.observability.yaml up --build -d --wait
```

To run two backends that share their state, add `--scale backend=2` to the `up` command. To run them in a local Kubernetes cluster, see [the Kubernetes notes](docs/deploy/kubernetes.md).

[`docker-compose.yml`](docker-compose.yml) explains how to use real providers. [`backend/.env.example`](backend/.env.example) lists every setting.

## Tests

The tests need the Node version in [`.nvmrc`](.nvmrc).

```bash
cd backend
npm ci
npm test
```

The MongoDB tests run only when `MONGODB_URI` is set, and the Redis tests only when `REDIS_URL` is set. Both delete the data they create. The Redis tests also pause the server and drop its connections, so point them at a Redis that nothing else uses. [CI](.github/workflows/ci.yml) runs them against MongoDB 8 and Redis 8, and it also runs the frontend tests.

- A [failure test](deploy/test/failure-test.sh) starts the whole Compose stack in CI and breaks it: the first provider fails every call, and then MongoDB stops. Callers must still get answers.
- A [shared state test](deploy/test/shared-state-test.sh) runs two backends in CI, then stops and freezes Redis. Callers must still get answers.
- A [telemetry test](deploy/test/telemetry-test.sh) finds a failover in Tempo and Prometheus, checks that its prompt is not there, and stops the collector. Callers must still get answers.
- A [Kubernetes test](deploy/test/k8s-test.sh) deletes pods, rolls out broken versions and stops MongoDB in a local cluster while clients send requests. Every request must get an answer.
- One [contract test suite](backend/test/integration/storeContract.ts) runs against both the in-memory store and MongoDB, and [another](backend/test/integration/breakerContract.ts) against the in-memory breaker and the Redis one.
- The [API tests](backend/test/integration/api.test.ts) check that prompts, answers and provider error messages stay hidden without a key.

## Known limits

- Without `REDIS_URL`, breaker state and the rate window live in one process, and a restart clears them.
- The queue always lives in one process. Waiting requests are lost when it dies, priorities apply within one instance, and the dashboard shows the queue of whichever instance answers.
- A result that arrives while Redis is away is lost for the shared breaker. A trial that ends that way blocks its provider until the deadline, 20 seconds by default.
- Requests rejected by a full queue get a 503 and are only counted, until the next restart. The error rate in the statistics leaves them out.
- A client that disconnects does not cancel its request. The provider is still called and the result is stored.
- The timeout applies to each provider. With three providers and the default of 15 seconds, a request can take 45 seconds plus its time in the queue.
- Statistics and request metadata are public to anyone who can reach the API.
- All clients share one API key, so usage cannot be separated by client. A second key allows deletion only.
- Telemetry from a time when the collector cannot be reached can be lost. The records in MongoDB are the complete source.
- MongoDB in the Compose file has no password. The file is meant for local use.
- Costs are estimates from [list prices](backend/config/prices.json), not billed amounts.

## History

- **October 2025**: first version, a take-home project with Gemini only.
- **February 2026**: more providers, a queue and circuit breakers.
- **December 2026**: rebuilt in TypeScript with tests. The tag `baseline-2026-12` holds the code before the rebuild.

The rebuild was written with AI assistance.
