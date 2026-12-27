# shellcheck shell=bash
CLUSTER=llm-obs
# shellcheck disable=SC2034 # used by the scripts that source this file
URL=http://127.0.0.1:8081

fail() {
  echo "error: $*" >&2
  exit 1
}

for tool in docker kind kubectl jq; do
  command -v "$tool" >/dev/null || fail "$tool is not installed"
done

# Always names the context, so that a script can never act on another cluster.
k() { kubectl --context "kind-$CLUSTER" --namespace llm-obs "$@"; }
