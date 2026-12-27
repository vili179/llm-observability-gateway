#!/usr/bin/env bash
# Checks a running stack from the outside.
#
#   API_KEY=... deploy/smoke.sh http://host
set -euo pipefail
url=${1:?usage: API_KEY=... deploy/smoke.sh <base url>}
: "${API_KEY:?must be set}"
failures=0

# check <name> <expected status> <curl arguments...>
check() {
  local name=$1 expected=$2 actual
  shift 2
  actual=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$@" || true)
  if [ "$actual" = "$expected" ]; then
    echo "ok    $name"
  else
    echo "FAIL  $name: expected HTTP $expected, got $actual"
    failures=$((failures + 1))
  fi
}

# The header goes through stdin, because arguments are visible to every process on this machine.
with_key() {
  local name=$1 expected=$2
  shift 2
  check "$name" "$expected" --header @- "$@" <<<"x-api-key: $API_KEY"
}

generate=(--header 'content-type: application/json' --data '{"prompt":"Smoke test"}' "$url/api/generate")

check "dashboard loads" 200 "$url/"
check "API is healthy" 200 "$url/api/health"
check "database is reachable" 200 "$url/api/ready"
check "generate without a key is refused" 401 "${generate[@]}"
with_key "generate with the key works" 200 "${generate[@]}"
with_key "delete with the ordinary key is refused" 401 --request DELETE "$url/api/requests"

[ "$failures" -eq 0 ] || exit 1
