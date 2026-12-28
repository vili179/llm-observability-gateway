# LLM Observability Gateway

An application that depends on one LLM provider fails whenever that provider fails. This gateway sends the request to the next provider instead. It is for teams that call LLM APIs and have to decide which provider to try first and when to stop calling one that fails.

[Run it with mock providers](#run-it), no API key from a provider needed.

In a [load test with mock providers](docs/results/loadtest.md), where the first was set to fail 30% of its calls and the backups never to fail, failover raised the success rate from **70.0% to 100.0%** and added **60.1 ms** at p95 with the circuit breaker off. In a [benchmark of three real providers](docs/results/benchmark.md), 305 of 315 calls over three days returned text.

The gateway stores one record per finished request, with every provider attempt, its latency and its error. A React dashboard reads these records and refreshes every 10 seconds.

![Dashboard for the last 24 hours: 5 of 303 requests failed. The breaker of the first of three providers is open. Charts show latency, answered and failed requests, and tokens over time.](docs/images/dashboard.png)

*Mock providers and synthetic requests, priced at Groq's list price as an example. The first provider failed three times in a row, so its breaker is open and requests go to the second.*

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

## The main trade-off

After three failures in a row, the circuit breaker stops calling a provider for 30 seconds. That removes the wait for calls that are likely to fail, but it also gives up calls that would have worked.

In the load test, the first provider still answered 70% of its calls. With the breaker on, about 99% of requests skipped it. The 60.1 ms that failover added at p95 shrank to 0.9 ms, and the backups carried almost all the traffic.

The default favors speed, because an answer from the second provider is as useful to the caller as one from the first. If the backups were much more expensive or close to their rate limits, a higher `BREAKER_FAILURE_THRESHOLD` would be the better choice. Numbers: [`loadtest.md`](docs/results/loadtest.md). Code: [`circuitBreaker.ts`](backend/src/core/circuitBreaker.ts).

## A failure that looked like success

**Found.** Before the rebuild, the old server was started without provider keys and got one prompt. It [answered HTTP 200](docs/baseline.md) with the text "All providers failed" and stored nothing. Its error rate could not include the requests that failed completely.

**Fixed.** The caller now gets 502 when every provider failed, or 503 when every breaker is open. Both failures are stored, and the error contains the id of the record. Code: [`app.ts`](backend/src/http/app.ts).

**Kept fixed.** An [API test](backend/test/integration/api.test.ts) makes every provider fail, then checks both the 502 and the error rate. CI runs it on every push.

## Results

### Load test: failover answered every request, and the breaker removed almost all of its delay

All providers here are mocks with injected failures, so this measures the gateway and not a provider. Each value is the median of three rounds of 60 seconds with 20 workers.

| Scenario | Success rate | p95 latency |
|---|--:|--:|
| A: three healthy providers | 100.0% | 74.7 ms |
| B: one provider that fails 30% of calls, no failover | 70.0% | 74.7 ms |
| C: failover on, breaker off | 100.0% | 134.8 ms |
| D: failover on, breaker on | 100.0% | 75.6 ms |

- Failover added 60.1 ms to p95 (C minus A), because the failed call has to finish first.
- With the breaker on, p95 was 0.9 ms above A. The three rounds of A differ by as much.
- A failed mock call takes about 60 ms. A real timeout takes up to 15 seconds, so failover from it costs far more.

To compute these tables again from the committed raw files, run this from `backend/` after `npm ci`:

```bash
npm run -s loadtest:suite -- --report-only
```

Sources: [results and method](docs/results/loadtest.md), [raw files](docs/results/loadtest/), [script](backend/scripts/loadtest-suite.ts).

### Benchmark: real providers answered 305 of 315 calls

The same 35 prompts went to each provider on each of three days, 2026-12-26 to 2026-12-28.

| Provider | Model | Calls | Answered | p50 latency | p95 latency |
|---|---|--:|--:|--:|--:|
| Groq | `openai/gpt-oss-20b` | 105 | 105 | 397 ms | 790 ms |
| Gemini | `gemini-3.5-flash-lite` | 105 | 102 | 767 ms | 3829 ms |
| OpenRouter | `nvidia/nemotron-3.5-lightning:free` | 105 | 98 | 5118 ms | 12376 ms |

- Each provider ran a different model, so the data cannot separate the provider from the model. The table does not rank the providers.
- "Answered" means that the provider returned text. Answer quality was not scored.
- Five of the ten failures were timeouts after 15 seconds, four were 502 or 503 responses, and one answer used all its output tokens before it said anything. No call was rate-limited.
- One extraction prompt failed on OpenRouter on all three days.
- Latency covers answered calls only.

To compute the table again from the [committed records](analytics/data/benchmark_requests.ndjson), run the [Spark job](analytics/spark/README.md). It needs Java but no database and no cloud account.

Sources: [results](docs/results/benchmark.md), [method](docs/results/benchmark-method.md), [script](backend/scripts/benchmark.ts).

## Run it

You need Docker with Compose. The default setup uses mock providers, so it needs no provider key.

```bash
git clone https://github.com/vili179/llm-observability-gateway.git
cd llm-observability-gateway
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

When a request fails, the status and the error code say what to do:

| Status and code | What happened | What to do |
|---|---|---|
| 400 `invalid_request` | The body is malformed or a field is wrong | Fix the field that the message names |
| 401 `unauthorized` | The `x-api-key` header is missing or wrong | Send the value of `API_KEY` |
| 502 `all_providers_failed` | Every provider was tried or skipped, and none answered | Send the key with `GET /api/requests` and find the returned `requestId` to see each provider's error |
| 503 `no_provider_available` | Every breaker is open | Wait until a breaker allows a trial call, 30 seconds by default |
| 503 `queue_full` | Too many requests are waiting | Wait for the seconds given in `Retry-After` |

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

## Other decisions

**Providers are tried in a configured order.** The version before the rebuild shuffled them for each request. A fixed order makes it predictable which provider answers and what a request costs. The first provider takes all the traffic while it is healthy. Code: [`llmService.ts`](backend/src/core/llmService.ts).

**An open breaker admits one trial call.** After the cool-down, one request tests the provider and the others skip it. The alternative was to let all waiting requests through. That burst could overload a provider that is just recovering. Code: [`circuitBreaker.ts`](backend/src/core/circuitBreaker.ts).

**Several instances share breaker states and the rate limit through Redis.** Without it, every instance calls a dead provider until its own breaker opens, and each one uses the full rate limit. A [test with two instances](backend/test/integration/redis.test.ts) shows both cases: the second instance makes 3 failing calls without Redis and none with it. Each change of state is a Lua script, because separate reads and writes would let two instances take the only trial call. An instance that dies during its trial loses it after a deadline. Code: [`redisClient.ts`](backend/src/shared/redisClient.ts).

**A Redis outage costs coordination, not answers.** Each instance then uses a breaker of its own and its own rate limit, and `/api/providers` reports `degraded`. The alternative was to refuse requests, which would turn a failure of Redis into a failure of the gateway. While Redis is away, the total rate can reach the limit times the number of instances. A frozen Redis delays one call per second by 250 ms, and the others skip it. Code: [`sharedState.ts`](backend/src/shared/sharedState.ts).

**The answer survives a failed database write.** The response then carries `persisted: false`, and the server logs the error. Returning a 500 would discard an answer that the provider has already generated. The gateway waits at most 2 seconds for the write, because a frozen database would otherwise delay every answer. The cost is a missing record in the statistics. Code: [`llmService.ts`](backend/src/core/llmService.ts).

**Traces and metrics come from the stored record.** When a request is finished, its record becomes one OpenTelemetry trace with a span per provider call, plus latency, token and error metrics. The names follow the [GenAI conventions](https://github.com/open-telemetry/semantic-conventions-genai), which are still marked as in development and can change. Measuring everything a second time would let Grafana and the dashboard disagree. The cost is that a trace appears only after the request, and that it does not continue the trace of the caller. Prompts, answers and provider error messages are never exported. Code: [`recordTelemetry.ts`](backend/src/telemetry/recordTelemetry.ts).

**Unknown tokens and costs are `null`, not 0.** A zero would claim that the request was free. The statistics count the requests without a known cost or a complete token count, so a reader can see that the totals are lower bounds. A failed request counts as unknown. Code: [`pricing.ts`](backend/src/core/pricing.ts).

**Each request is one document with its attempts embedded.** The alternative was a second collection for attempts. One insert writes the whole request, so a crash cannot leave half of it behind. Statistics per provider have to unwind the attempts. Code: [`mongoRequestStore.ts`](backend/src/store/mongoRequestStore.ts).

**The benchmark calls one provider per request and never retries.** With failover or retries, a second answer would replace the failure that the benchmark should count. Code: [`benchmarkRun.ts`](backend/scripts/lib/benchmarkRun.ts).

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
- **December 2026**: rebuilt in TypeScript with tests. The code before the rebuild is at [`f61a522`](https://github.com/vili179/llm-observability-gateway/tree/f61a5224df49a88958cbca3d8d2ce91d2f785e84).

The rebuild was written with AI assistance.
