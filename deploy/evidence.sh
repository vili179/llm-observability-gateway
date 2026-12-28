#!/usr/bin/env bash
# Records what the demo looks like on AWS, for the time after teardown. Reads only.
# Run it after deploy.sh:
#
#   deploy/evidence.sh > ~/llm-obs-evidence.txt
#
# The account number, the addresses and the instance id are masked, so the output can be shared.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

require_tools aws curl git jq
account=$(account_id)
output() {
  aws cloudformation describe-stacks --stack-name "$STACK" --output text \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"
}
instance=$(output InstanceId)
url=$(output Url)

mask() {
  sed -E -e "s/$account/<account>/g" -e "s/$instance/<instance>/g" \
    -e 's/([0-9]{1,3}\.){3}[0-9]{1,3}/<address>/g' -e 's/[^[:space:]]+@[^[:space:]]+/<email>/g'
}
section() { printf '\n== %s\n' "$1"; }

{
  echo "Recorded $(date -u +%Y-%m-%dT%H:%M:%SZ), region $AWS_REGION, commit $(git rev-parse --short=12 HEAD)"

  section "stack"
  aws cloudformation describe-stacks --stack-name "$STACK" --output text \
    --query 'Stacks[0].[StackStatus,CreationTime]'
  aws cloudformation list-stack-resources --stack-name "$STACK" --output text \
    --query 'StackResourceSummaries[].[ResourceType,ResourceStatus]'

  section "instance"
  aws ec2 describe-instances --instance-ids "$instance" --output text \
    --query 'Reservations[0].Instances[0].[InstanceType,Architecture,State.Name,LaunchTime]'

  section "log streams"
  aws logs describe-log-streams --log-group-name "$LOG_GROUP" --output text \
    --query 'logStreams[].logStreamName'

  section "budgets"
  aws budgets describe-budgets --account-id "$account" --output text \
    --query 'Budgets[].[BudgetName,BudgetLimit.Amount,BudgetLimit.Unit]'

  section "statistics of the running gateway"
  # Only the totals: the rest is one entry per time bucket.
  curl -fsS --max-time 10 "$url/api/stats?window=24h" | jq .totals
} | mask
