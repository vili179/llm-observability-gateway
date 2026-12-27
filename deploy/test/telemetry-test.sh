#!/usr/bin/env bash
# Checks that a failover arrives in Tempo and Prometheus without its prompt, and that callers still
# get answers when the collector is gone. Needs the stack with telemetry:
#
#   export API_KEY=... ADMIN_API_KEY=... MOCK_PROVIDERS=mock-a:50:1,mock-b:50:0
#   docker compose -f docker-compose.yml -f compose.observability.yaml up --build --detach --wait
#   deploy/test/telemetry-test.sh
#
# With these providers, mock-a fails every call. Starts the collector again when it is done.
set -euo pipefail
cd "$(dirname "$0")/../.."
url=${1:-http://127.0.0.1:8080}
grafana=${2:-http://127.0.0.1:3001}
: "${API_KEY:?must be set}"
compose=(docker compose -f docker-compose.yml -f compose.observability.yaml)
marker="telemetry-test-$RANDOM$RANDOM"
answer=null

fail() { echo "FAIL  $1" >&2; jq . >&2 <<<"$answer" || echo "$answer" >&2; exit 1; }

# The header goes through stdin, because arguments are visible to every process.
generate() {
  curl -sS --max-time 20 --header @- --json "{\"prompt\": \"$marker\"}" "$url/api/generate" \
    <<<"x-api-key: $API_KEY"
}

# eventually <name> <jq condition> <curl arguments...>: exports are batched, so data arrives late.
eventually() {
  local name=$1 condition=$2
  shift 2
  for _ in {1..45}; do
    answer=$(curl -sS --max-time 5 "$@" || echo null)
    jq -e "$condition" >/dev/null 2>&1 <<<"$answer" && { echo "ok    $name"; return; }
    sleep 1
  done
  fail "$name"
}

tempo="$grafana/api/datasources/proxy/uid/tempo"
prometheus="$grafana/api/datasources/proxy/uid/prometheus"

# Closed breakers, so the first request really calls mock-a.
"${compose[@]}" exec -T redis redis-cli FLUSHALL >/dev/null
answer=$(generate)
request_id=$(jq -r .requestId <<<"$answer")
[[ $(jq -c '[.attempts[].status]' <<<"$answer") == '["error","success"]' ]] || fail "a request that fails over"

eventually "the trace can be found by the id of the stored record" '.traces | length == 1' \
  --get "$tempo/api/search" --data-urlencode "q={ span.llm_gateway.request.id = \"$request_id\" }"
trace_id=$(jq -r '.traces[0].traceID' <<<"$answer")
eventually "it shows the failed call and the one that answered" \
  '[.. | objects | select(has("spanId")) | .name] | sort == ["chat mock-model", "chat mock-model", "llm_gateway.request"]' \
  "$tempo/api/traces/$trace_id"
grep -q "$marker" <<<"$answer" && fail "the trace does not contain the prompt"
echo "ok    the trace does not contain the prompt"

eventually "Prometheus counts the failed call by reason" '.data.result | length > 0' \
  --get "$prometheus/api/v1/query" \
  --data-urlencode 'query=gen_ai_client_operation_duration_seconds_count{gen_ai_provider_name="mock-a", error_type="server_error"} > 0'
eventually "Grafana has the dashboard" '.dashboard.title == "LLM gateway"' "$grafana/api/dashboards/uid/llm-gateway"

"${compose[@]}" stop --timeout 5 telemetry 2>/dev/null
trap '"${compose[@]}" start telemetry 2>/dev/null' EXIT
answer=$(generate)
jq -e '.status == "success" and .persisted' >/dev/null <<<"$answer" || fail "without a collector, callers get answers"
echo "ok    without a collector, callers get answers"
