#!/usr/bin/env bash
# Tests teardown.sh against a fake aws command. Nothing here can reach AWS.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin" "$work/state"

# A resource exists while its file is in $work/state. Every call is written to $work/calls.
cat >"$work/bin/aws" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$FAKE/calls"
state=$FAKE/state
[ ! -e "$FAKE/expired" ] || [ "$1" = sts ] || { echo "An error occurred (ExpiredToken)" >&2; exit 254; }
lookup() { [ -e "$state/$1" ] || { echo "An error occurred ($2)" >&2; exit 254; }; }
name() { echo "$1" | tr / _; }
case "$1 $2" in
  "sts get-caller-identity") echo 000000000000 ;;
  "cloudformation describe-stacks")
    [ -e "$state/stack" ] || { echo "Stack with id $4 does not exist" >&2; exit 254; }
    cat "$state/stack" ;;
  "cloudformation delete-stack") [ -e "$FAKE/stuck" ] || rm "$state/stack" ;;
  "cloudformation wait") [ ! -e "$FAKE/stuck" ] ;;
  "ecr describe-repositories") lookup "$(name "$4")" RepositoryNotFoundException; echo "arn:$4" ;;
  "ecr list-tags-for-resource") cat "$state/$(name "${4#arn:}")" ;;
  "ecr delete-repository") rm "$state/$(name "$4")" ;;
  "ssm get-parameter") lookup "$(name "$4")" ParameterNotFound ;;
  "ssm delete-parameter") rm "$state/$(name "$4")" ;;
  "ec2 describe-instances") [ ! -e "$FAKE/stuck" ] || echo i-0123 ;;
  "ec2 describe-volumes" | "logs describe-log-groups") ;;
  *) echo "unexpected call: $*" >&2; exit 99 ;;
esac
EOF
chmod +x "$work/bin/aws"

reset() {
  rm -rf "$work/state" "$work/calls" "$work/stuck" "$work/expired"
  mkdir "$work/state"
  for resource in stack llm-obs-demo_backend llm-obs-demo_frontend; do
    echo llm-obs-demo >"$work/state/$resource"
  done
  touch "$work/state/_llm-obs_demo_api-key" "$work/state/_llm-obs_demo_admin-api-key"
}
# run <typed answer>: sets $status and $output
run() {
  status=0
  output=$(echo "$1" | FAKE=$work PATH="$work/bin:$PATH" deploy/teardown.sh 2>&1) || status=$?
}
deletions() { grep -cE ' delete-' "$work/calls" || true; }
expect() {
  if [ "$2" = "$3" ]; then
    echo "ok    $1"
  else
    printf 'FAIL  %s: expected %s, got %s\n%s\n' "$1" "$3" "$2" "$output"
    exit 1
  fi
}

reset
run llm-obs-demo
expect "deletes everything" "$status $(find "$work/state" -type f | wc -l | tr -d ' ')" "0 0"
expect "makes exactly the expected deletions" "$(grep -E ' delete-' "$work/calls" | tr '\n' ';')" \
  "cloudformation delete-stack --stack-name llm-obs-demo;ecr delete-repository --repository-name llm-obs-demo/backend --force;ecr delete-repository --repository-name llm-obs-demo/frontend --force;ssm delete-parameter --name /llm-obs/demo/api-key;ssm delete-parameter --name /llm-obs/demo/admin-api-key;"
expect "never touches the budgets" "$(grep -c '^budgets' "$work/calls" || true)" 0

rm "$work/calls"
run llm-obs-demo
expect "a second run deletes nothing and succeeds" "$status $(deletions)" "0 0"

reset
run yes
expect "another answer deletes nothing" "$status $(deletions)" "1 0"

reset
echo someone-else >"$work/state/stack"
run llm-obs-demo
expect "a stack without our tag is left alone" "$status $(deletions)" "1 0"

reset
touch "$work/stuck"
run llm-obs-demo
expect "reports what remains" "$status $(echo "$output" | grep -c '^REMAINING')" "1 2"

reset
touch "$work/expired"
run llm-obs-demo
expect "an expired sign-in never reads as gone" "$status $(echo "$output" | grep -c '^gone' || true)" "1 0"
