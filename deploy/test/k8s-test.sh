#!/usr/bin/env bash
# Breaks the local Kubernetes deployment in five ways while clients keep sending requests, and
# checks that every request gets an answer. Run deploy/k8s/up.sh first.
#
# It changes only the cluster that up.sh creates, and puts the deployment back when it fails.
set -euo pipefail
cd "$(dirname "$0")/../.."
source deploy/k8s/lib.sh

work=$(mktemp -d)
answer=null
good_revision=$(k get deployment backend -o jsonpath='{.metadata.annotations.deployment\.kubernetes\.io/revision}')
API_KEY=$(k get secret backend-keys -o jsonpath='{.data.API_KEY}' | base64 --decode)

check_failed() {
  echo "FAIL  $1" >&2
  echo "$answer" >&2
  k get pods >&2
  exit 1
}

# generate <url>: the key goes through stdin, because arguments are visible to every process.
generate() {
  curl -sS --max-time 20 --header @- --json '{"prompt": "kubernetes test"}' "$1/api/generate" <<<"x-api-key: $API_KEY"
}

# Clients that send one request after the other until the file "stop" exists.
start_clients() {
  rm -f "${work:?}"/*
  local i
  for i in 1 2 3; do
    while [[ ! -e "$work/stop" ]]; do
      curl -s -o /dev/null -w '%{http_code}\n' --max-time 20 --header @- --json '{"prompt": "load"}' \
        "$URL/api/generate" <<<"x-api-key: $API_KEY" >>"$work/codes.$i" || true
    done &
  done
}

expect_only_answers() {
  touch "$work/stop"
  wait
  local total failed
  total=$(cat "$work"/codes.* | wc -l)
  failed=$(cat "$work"/codes.* | grep -cv '^200$' || true)
  answer=$(cat "$work"/codes.* | sort | uniq -c)
  [[ $total -gt 0 && $failed -eq 0 ]] || check_failed "$1"
  echo "ok    $1 (all $((total)) requests answered)"
}

cleanup() {
  touch "$work/stop"
  wait
  if [[ ${broken:-} ]]; then
    k rollout undo deployment/backend --to-revision="$good_revision" >/dev/null 2>&1 || true
    k scale statefulset/mongo --replicas=1 >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

# During a broken rollout, this is the broken pod.
newest_pod() {
  k get pods -l app=backend --sort-by=.metadata.creationTimestamp -o name | tail -n 1
}

# wait_for <seconds> <description> <command...>
wait_for() {
  local seconds=$1 what=$2 i
  shift 2
  for ((i = 0; i < seconds; i++)); do
    "$@" >/dev/null 2>&1 && return
    sleep 1
  done
  check_failed "timed out: $what"
}

ready_replicas() { k get deployment backend -o jsonpath='{.status.readyReplicas}'; }

undo() {
  k rollout undo deployment/backend >/dev/null
  k rollout status deployment/backend --timeout 120s >/dev/null
}

# --- Shared state -------------------------------------------------------------------------------
k rollout status deployment/backend --timeout 60s >/dev/null
k exec deployment/redis -- redis-cli FLUSHALL >/dev/null
# A Service picks the pod itself, so this asks each pod directly.
ask_pod() {
  k exec "$1" -- node --input-type=module -e '
    const res = await fetch("http://127.0.0.1:8888/api/generate", {
      method: "POST",
      headers: { "x-api-key": process.env.API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "kubernetes test" }),
    });
    console.log((await res.json()).attempts.map(({ status }) => status).join(" "));'
}
# Without the pods of an earlier rollout, which can still be stopping.
pods=$(k get pods -l app=backend -o json | jq -r '.items[] | select(.metadata.deletionTimestamp == null) | .metadata.name')
first=pod/$(head -n 1 <<<"$pods")
second=pod/$(tail -n 1 <<<"$pods")
for _ in 1 2 3; do answer=$(ask_pod "$first"); done
[[ $answer == "error success" ]] || check_failed "pod 1 finds out that the first provider is down"
answer=$(ask_pod "$second")
[[ $answer == "skipped success" ]] || check_failed "pod 2 knows it without a failed call of its own"
echo "ok    pod 2 skips the provider that failed for pod 1"

# --- A pod goes away ----------------------------------------------------------------------------
start_clients
k delete "$first" >/dev/null
k rollout status deployment/backend --timeout 60s >/dev/null
expect_only_answers "a pod is deleted and replaced"

# --- A rollout ----------------------------------------------------------------------------------
start_clients
k rollout restart deployment/backend >/dev/null
k rollout status deployment/backend --timeout 120s >/dev/null
expect_only_answers "all pods are replaced by a rollout"

# --- A crash at startup -------------------------------------------------------------------------
broken=1
start_clients
k set env deployment/backend PROVIDER_MODE=typo >/dev/null
crashed() { [[ $(k get "$(newest_pod)" -o jsonpath='{.status.containerStatuses[0].restartCount}') -ge 1 ]]; }
wait_for 60 "the new pod crashes" crashed
names_setting() { k logs "$(newest_pod)" | grep "PROVIDER_MODE:"; }
wait_for 30 "the log names the wrong setting" names_setting
[[ $(ready_replicas) == 2 ]] || check_failed "both old pods stay ready"
undo
expect_only_answers "a version that crashes at startup is rolled back"

# --- A pod that never becomes ready -------------------------------------------------------------
start_clients
k patch deployment backend --type json --patch \
  '[{"op": "replace", "path": "/spec/template/spec/containers/0/readinessProbe/httpGet/path", "value": "/wrong"}]' >/dev/null
started() { [[ $(k get "$(newest_pod)" -o jsonpath='{.status.containerStatuses[0].started}') == true ]]; }
wait_for 60 "the new pod starts" started
probe_failed() { k get events --field-selector "involvedObject.name=$(basename "$(newest_pod)")" | grep "Readiness probe failed.*404"; }
wait_for 30 "the readiness probe fails" probe_failed
answer=$(k get "$(newest_pod)" -o jsonpath='{.status.containerStatuses[0].ready} {.status.containerStatuses[0].restartCount}')
# Unlike a failed liveness probe, this does not restart the container.
[[ $answer == "false 0" ]] || check_failed "the new pod runs, is not ready and is not restarted"
undo
expect_only_answers "a version that never becomes ready is rolled back"

# --- The database goes away ---------------------------------------------------------------------
start_clients
k scale statefulset/mongo --replicas=0 >/dev/null
k wait --for=delete pod/mongo-0 --timeout 60s >/dev/null
# Long enough for a readiness probe that depends on MongoDB to fail and take both pods away.
sleep 10
answer=$(generate "$URL" || true)
[[ $answer == *'"status":"success"'* && $answer == *'"persisted":false'* ]] || check_failed "an answer arrives without a database"
[[ $(ready_replicas) == 2 ]] || check_failed "both pods stay ready without a database"
k scale statefulset/mongo --replicas=1 >/dev/null
k rollout status statefulset/mongo --timeout 120s >/dev/null
stored_again() { [[ $(generate "$URL") == *'"persisted":true'* ]]; }
wait_for 30 "requests are stored again" stored_again
expect_only_answers "MongoDB stops and comes back"
broken=
