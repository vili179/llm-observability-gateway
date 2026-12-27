#!/usr/bin/env bash
# Deploys the demo to one EC2 instance. Safe to run again: every step reuses what already exists.
#
#   deploy/deploy.sh [--cidr 203.0.113.7/32]
#
# Without --cidr, only the public address of this machine may open the demo.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=lib.sh
. deploy/lib.sh

cidr=""
while [ $# -gt 0 ]; do
  case "$1" in
    --cidr) cidr=${2:?--cidr needs a value}; shift 2 ;;
    *) fail "unknown option: $1" ;;
  esac
done

require_tools aws docker git jq openssl curl
docker info >/dev/null 2>&1 || fail "Docker is not running"
# The image tag is the commit, so it must describe exactly what is inside the image.
[ -z "$(git status --porcelain)" ] || fail "commit or stash your changes first"
tag=$(git rev-parse --short=12 HEAD)

account=$(account_id)
for budget in $BUDGETS; do
  exists aws budgets describe-budget --account-id "$account" --budget-name "$budget" ||
    fail "budget $budget is missing; run deploy/budget.sh first"
done

if [ -z "$cidr" ]; then
  cidr="$(curl -fsS --max-time 10 https://checkip.amazonaws.com)/32"
fi
echo "account $account, region $AWS_REGION, commit $tag, open to $cidr"
printf 'Deploy? This starts to cost money. [y/N] '
read -r answer
[ "$answer" = y ] || fail "cancelled"

echo "== images"
registry="$account.dkr.ecr.$AWS_REGION.amazonaws.com"
for repository in $REPOSITORIES; do
  if ! exists aws ecr describe-repositories --repository-names "$repository"; then
    aws ecr create-repository --repository-name "$repository" --image-tag-mutability IMMUTABLE \
      --tags "Key=Project,Value=$PROJECT_TAG" >/dev/null
  fi
done
trap 'docker logout "$registry" >/dev/null 2>&1 || true' EXIT
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry" >/dev/null
for repository in $REPOSITORIES; do
  if exists aws ecr describe-images --repository-name "$repository" --image-ids "imageTag=$tag"; then
    echo "$repository:$tag is already there"
  else
    # Without provenance data, one tag is one image, which keeps the registry easy to read.
    docker build --platform linux/arm64 --provenance=false --push \
      -t "$registry/$repository:$tag" "${repository##*/}"
  fi
done

echo "== keys"
for parameter in $PARAMETERS; do
  if ! exists aws ssm get-parameter --name "$parameter"; then
    # Through stdin, because arguments are visible to every process on this machine.
    openssl rand -hex 24 | jq -R --arg name "$parameter" --arg tag "$PROJECT_TAG" \
      '{Name: $name, Type: "SecureString", Value: ., Tags: [{Key: "Project", Value: $tag}]}' |
      aws ssm put-parameter --cli-input-json file:///dev/stdin >/dev/null
  fi
done

echo "== stack"
aws cloudformation deploy --stack-name "$STACK" --template-file deploy/stack.yaml \
  --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --parameter-overrides "AllowedCidr=$cidr" --tags "Project=$PROJECT_TAG"
output() {
  aws cloudformation describe-stacks --stack-name "$STACK" --output text \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"
}
instance=$(output InstanceId)
url=$(output Url)

echo "== instance $instance"
for _ in $(seq 60); do
  ping=$(aws ssm describe-instance-information --output text \
    --filters "Key=InstanceIds,Values=$instance" --query 'InstanceInformationList[0].PingStatus')
  [ "$ping" = Online ] && break
  sleep 5
done
[ "$ping" = Online ] || fail "the instance is not online; if it reached its lifetime and terminated itself, run deploy/teardown.sh and deploy again"

# Contains no secret: Run Command keeps its input in a readable history. The instance fetches the
# keys itself.
command_id=$(
  {
    printf 'export AWS_REGION=%q REGISTRY=%q TAG=%q COMPOSE_FILE_BASE64=%q\n' \
      "$AWS_REGION" "$registry" "$tag" "$(base64 <deploy/compose.aws.yaml | tr -d '\n')"
    cat deploy/host/bootstrap.sh
  } | base64 | tr -d '\n' | jq -R --arg instance "$instance" '{
    DocumentName: "AWS-RunShellScript",
    InstanceIds: [$instance],
    Parameters: {
      commands: ["echo \(.) | base64 -d > /root/bootstrap.sh && bash /root/bootstrap.sh"],
      executionTimeout: ["900"]
    }
  }' | aws ssm send-command --cli-input-json file:///dev/stdin --query Command.CommandId --output text
)
invocation() {
  aws ssm get-command-invocation --command-id "$command_id" --instance-id "$instance" --output text --query "$1"
}
status=Pending
for _ in $(seq 180); do
  sleep 5
  # Right after sending, the invocation may not exist yet.
  status=$(invocation Status 2>/dev/null || echo Pending)
  case "$status" in Pending | InProgress | Delayed) ;; *) break ;; esac
done
invocation StandardOutputContent
if [ "$status" != Success ]; then
  invocation StandardErrorContent >&2
  fail "the setup on the instance ended with status $status; run deploy.sh again after fixing it"
fi

echo "== smoke test"
API_KEY=$(aws ssm get-parameter --with-decryption --name /llm-obs/demo/api-key --query Parameter.Value --output text)
export API_KEY
deploy/smoke.sh "$url"

cat <<EOF

The demo is at $url
To copy the API key without printing it (macOS):
  aws ssm get-parameter --region $AWS_REGION --with-decryption --name /llm-obs/demo/api-key --query Parameter.Value --output text | tr -d '\n' | pbcopy
When you are done: deploy/teardown.sh
EOF
