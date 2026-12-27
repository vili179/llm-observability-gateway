# shellcheck shell=bash
# Names shared by the deploy scripts. They are fixed on purpose: teardown.sh deletes by these names,
# so a configurable name could leave something behind or point at something else.

export AWS_REGION="${AWS_REGION:-us-east-2}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""

# shellcheck disable=SC2034 # used by the scripts that source this file
{
  STACK=llm-obs-demo
  PROJECT_TAG=llm-obs-demo
  REPOSITORIES="llm-obs-demo/backend llm-obs-demo/frontend"
  PARAMETERS="/llm-obs/demo/api-key /llm-obs/demo/admin-api-key"
  LOG_GROUP=/llm-obs/demo
  BUDGETS="llm-obs-zero-spend llm-obs-monthly-10-usd"
}

fail() {
  echo "error: $*" >&2
  exit 1
}

require_tools() {
  local tool
  for tool in "$@"; do
    command -v "$tool" >/dev/null || fail "$tool is not installed"
  done
}

# Also proves that the sign-in works, before anything else can fail in a confusing way.
account_id() {
  aws sts get-caller-identity --query Account --output text || fail "not signed in to AWS"
}

# aws_json <command...>: runs an aws command with the JSON request on stdin.
# The CLI cannot read the request from a pipe itself, so it goes through a file that only this user
# can read. The request can hold a secret, so the file is removed also after a failure.
aws_json() {
  local request status=0
  request=$(mktemp)
  cat >"$request"
  aws "$@" --cli-input-json "file://$request" || status=$?
  rm -f "$request"
  return "$status"
}

# Runs a read-only aws command. Returns 0 if the resource exists and 1 if AWS says it does not.
# Any other failure stops the script: an expired sign-in must never read as "it is gone".
exists() {
  local output
  if output=$("$@" 2>&1); then
    return 0
  fi
  case "$output" in
    *NotFound* | *"does not exist"*) return 1 ;;
    *) fail "cannot check a resource: $output" ;;
  esac
}
