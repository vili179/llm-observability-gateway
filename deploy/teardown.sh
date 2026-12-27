#!/usr/bin/env bash
# Deletes everything that deploy.sh created, then checks that it is gone. Safe to run again.
# The budgets stay: they cost nothing and keep watching the account.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

require_tools aws
account=$(account_id)

stack_exists() { exists aws cloudformation describe-stacks --stack-name "$STACK"; }
repository_exists() { exists aws ecr describe-repositories --repository-names "$1"; }
parameter_exists() { exists aws ssm get-parameter --name "$1"; }

# Something with the right name but without our tag was not created by deploy.sh.
require_tag() {
  [ "$2" = "$PROJECT_TAG" ] || fail "$1 lacks the tag Project=$PROJECT_TAG; nothing more was deleted"
}

echo "This deletes the demo in account $account, region $AWS_REGION:"
echo "  stack $STACK (instance, disk, security group, role, logs)"
echo "  image repositories: $REPOSITORIES"
echo "  parameters: $PARAMETERS"
printf 'Type %s to continue: ' "$STACK"
read -r answer
[ "$answer" = "$STACK" ] || fail "cancelled, nothing was deleted"

if stack_exists; then
  require_tag "stack $STACK" "$(aws cloudformation describe-stacks --stack-name "$STACK" --output text \
    --query "Stacks[0].Tags[?Key=='Project'].Value")"
  aws cloudformation delete-stack --stack-name "$STACK"
  echo "waiting for the stack to be deleted, usually a few minutes"
  # The final check reports a failure, together with everything else that is left.
  aws cloudformation wait stack-delete-complete --stack-name "$STACK" || true
fi

for repository in $REPOSITORIES; do
  if repository_exists "$repository"; then
    arn=$(aws ecr describe-repositories --repository-names "$repository" --output text \
      --query 'repositories[0].repositoryArn')
    require_tag "repository $repository" "$(aws ecr list-tags-for-resource --resource-arn "$arn" --output text \
      --query "tags[?Key=='Project'].Value")"
    aws ecr delete-repository --repository-name "$repository" --force >/dev/null
  fi
done

for parameter in $PARAMETERS; do
  if parameter_exists "$parameter"; then
    aws ssm delete-parameter --name "$parameter"
  fi
done

echo
remaining=0
report() {
  if [ "$2" = gone ]; then
    echo "gone       $1"
  else
    echo "REMAINING  $1"
    remaining=$((remaining + 1))
  fi
}
# These calls answer with an empty list, not with an error, when nothing is left.
report_list() {
  local found
  found=$(shift && "$@") || fail "cannot check: $1"
  if [ -z "$found" ] || [ "$found" = None ]; then report "$1" gone; else report "$1: $found" left; fi
}

if stack_exists; then report "stack $STACK" left; else report "stack $STACK" gone; fi
for repository in $REPOSITORIES; do
  if repository_exists "$repository"; then report "repository $repository" left; else report "repository $repository" gone; fi
done
for parameter in $PARAMETERS; do
  if parameter_exists "$parameter"; then report "parameter $parameter" left; else report "parameter $parameter" gone; fi
done
report_list "tagged instances" aws ec2 describe-instances --output text \
  --filters "Name=tag:Project,Values=$PROJECT_TAG" "Name=instance-state-name,Values=pending,running,stopping,stopped,shutting-down" \
  --query 'Reservations[].Instances[].InstanceId'
report_list "tagged disks" aws ec2 describe-volumes --output text \
  --filters "Name=tag:Project,Values=$PROJECT_TAG" --query 'Volumes[].VolumeId'
report_list "log group $LOG_GROUP" aws logs describe-log-groups --output text \
  --log-group-name-prefix "$LOG_GROUP" --query 'logGroups[].logGroupName'

if [ "$remaining" -gt 0 ]; then
  fail "$remaining items remain; run this script again, then check the AWS console"
fi
echo "Nothing is left except the budgets."
