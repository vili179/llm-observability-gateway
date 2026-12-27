#!/usr/bin/env bash
# Runs two backends against one Redis, then stops and freezes Redis, and checks that callers still
# get answers. Needs the running Compose stack:
#
#   export API_KEY=... ADMIN_API_KEY=... MOCK_PROVIDERS=mock-a:50:1,mock-b:50:0
#   docker compose up --build --detach --wait
#   deploy/test/shared-state-test.sh
#
# With these providers, mock-a fails every call. Goes back to one backend when it is done.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${API_KEY:?must be set}"
answer=null

fail() { echo "FAIL  $1" >&2; jq . >&2 <<<"$answer" || echo "$answer" >&2; exit 1; }

# generate <instance>: sends one prompt to that backend and adds the total time as .tookMs.
# Goes past nginx, which would pick a backend itself. The key comes from the container's environment.
generate() {
  docker compose exec -T --index "$1" backend node --input-type=module -e '
    const startedAt = performance.now();
    const res = await fetch("http://127.0.0.1:8888/api/generate", {
      method: "POST",
      headers: { "x-api-key": process.env.API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "shared state test" }),
    });
    const body = await res.json();
    console.log(JSON.stringify({ ...body, tookMs: Math.round(performance.now() - startedAt) }));'
}

coordination() {
  docker compose exec -T --index "$1" backend node --input-type=module -e '
    const res = await fetch("http://127.0.0.1:8888/api/providers");
    console.log((await res.json()).coordination);'
}

# expect <name> <jq condition on $answer>
expect() {
  jq -e "$2" >/dev/null <<<"$answer" || fail "$1"
  echo "ok    $1"
}

expect_status() {
  local i
  for i in {1..20}; do
    [[ $(coordination 1) == "$1" && $(coordination 2) == "$1" ]] && { echo "ok    both backends report \"$1\""; return; }
    sleep 0.5
  done
  answer='null'; fail "both backends report \"$1\""
}

restore() {
  docker compose unpause redis >/dev/null 2>&1 || true
  docker compose up --detach --wait --no-recreate --scale backend=1 >/dev/null 2>&1 || true
}
trap restore EXIT

docker compose up --detach --wait --no-recreate --scale backend=2 2>/dev/null
# Earlier tests may have opened a breaker.
docker compose exec -T redis redis-cli FLUSHALL >/dev/null
expect_status shared

for _ in 1 2 3; do answer=$(generate 1); done
expect "backend 1 finds out that the first provider is down" '[.attempts[].status] == ["error", "success"]'
answer=$(generate 2)
expect "backend 2 knows it without a failed call of its own" '[.attempts[].status] == ["skipped", "success"]'

docker compose stop --timeout 5 redis 2>/dev/null
answer=$(generate 1)
expect "without Redis, backend 1 answers" '.status == "success"'
answer=$(generate 2)
expect "without Redis, backend 2 answers" '.status == "success"'
expect_status degraded

docker compose start redis 2>/dev/null
expect_status shared

docker compose pause redis 2>/dev/null
answer=$(generate 1)
# Two provider calls of about 60 ms and one timeout of 250 ms, plus room for a slow machine.
expect "with a frozen Redis, the answer takes less than a second" '.status == "success" and .tookMs < 1000'
docker compose unpause redis 2>/dev/null
expect_status shared
