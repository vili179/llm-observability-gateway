# Error codes of the API

| Status and code | What happened | What to do |
|---|---|---|
| 400 `invalid_request` | The body is malformed or a field is wrong | Fix the field that the message names |
| 401 `unauthorized` | The `x-api-key` header is missing or wrong | Send the value of `API_KEY` |
| 502 `all_providers_failed` | Every provider was tried or skipped, and none answered | Send the key with `GET /api/requests` and find the returned `requestId` to see each provider's error |
| 503 `no_provider_available` | Every breaker is open | Wait until a breaker allows a trial call, 30 seconds by default |
| 503 `queue_full` | Too many requests are waiting | Wait for the seconds given in `Retry-After` |
