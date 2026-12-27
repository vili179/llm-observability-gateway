#!/usr/bin/env bash
# Breaks the local Compose stack in two ways and checks that callers still get answers.
#
#   export API_KEY=... ADMIN_API_KEY=... MOCK_PROVIDERS=mock-a:50:1,mock-b:50:0
#   docker compose up --build --detach --wait
#   deploy/test/failure-test.sh
#
# With these providers, mock-a fails every call. Starts MongoDB again when it is done.
set -euo pipefail
cd "$(dirname "$0")/../.."
url=${1:-http://127.0.0.1:8080}
: "${API_KEY:?must be set}"

fail() { echo "FAIL  $1" >&2; echo "$answer" | jq . >&2 || echo "$answer" >&2; exit 1; }

# Prints the answer. The header goes through stdin, because arguments are visible to every process.
generate() {
  curl -sS --max-time 20 --header @- --json '{"prompt": "failure test"}' "$url/api/generate" \
    <<<"x-api-key: $API_KEY"
}

# expect <name> <jq condition on $answer>
expect() {
  jq -e "$2" >/dev/null <<<"$answer" || fail "$1"
  echo "ok    $1"
}

answer=$(generate)
expect "the second provider answers when the first one fails" \
  '.provider == "mock-b" and [.attempts[].status] == ["error", "success"] and .persisted'

for _ in 1 2 3; do answer=$(generate); done
expect "after three failures in a row, the first provider is skipped" \
  '[.attempts[].status] == ["skipped", "success"]'

docker compose stop --timeout 5 mongo 2>/dev/null
trap 'docker compose start mongo 2>/dev/null' EXIT
answer=$(generate)
expect "without a database, the answer arrives and says that it was not stored" \
  '.status == "success" and .persisted == false'
