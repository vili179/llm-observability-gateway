#!/usr/bin/env bash
# Creates two budgets with email alerts. Run it before the first deployment.
#
#   deploy/budget.sh you@example.com                        creates both
#   deploy/budget.sh you@example.com llm-obs-zero-spend     creates only that one
#
# A budget sends an email and stops nothing. AWS updates the figures only a few times a day, so
# the limits that act at once are the lifetime of the instance and teardown.sh.
set -euo pipefail
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

email=${1:?usage: deploy/budget.sh <email address for the alerts> [budget name]}
only=${2:-}
case " $BUDGETS " in *" ${only:-llm-obs-zero-spend} "*) ;; *) fail "unknown budget $only; the names are: $BUDGETS" ;; esac
require_tools aws jq
account=$(account_id)

# create_budget <name> <limit in USD> <ACTUAL|FORECASTED>:<threshold>:<ABSOLUTE_VALUE|PERCENTAGE>...
create_budget() {
  local name=$1 limit=$2 alerts
  shift 2
  [ -z "$only" ] || [ "$only" = "$name" ] || return 0
  if exists aws budgets describe-budget --account-id "$account" --budget-name "$name"; then
    echo "budget $name already exists"
    return
  fi
  alerts=$(printf '%s\n' "$@" | jq -R 'split(":") | {type: .[0], threshold: (.[1] | tonumber), unit: .[2]}' | jq -s .)
  jq -n --arg account "$account" --arg name "$name" --arg limit "$limit" --arg email "$email" \
    --argjson alerts "$alerts" '{
      AccountId: $account,
      Budget: {
        BudgetName: $name,
        BudgetType: "COST",
        TimeUnit: "MONTHLY",
        BudgetLimit: {Amount: $limit, Unit: "USD"},
        # By default AWS subtracts credits first, so a budget would stay at 0 until they run out.
        CostTypes: {IncludeCredit: false, IncludeRefund: false}
      },
      NotificationsWithSubscribers: [$alerts[] | {
        Notification: {
          NotificationType: .type,
          ComparisonOperator: "GREATER_THAN",
          Threshold: .threshold,
          ThresholdType: .unit
        },
        Subscribers: [{SubscriptionType: "EMAIL", Address: $email}]
      }]
    }' | aws_json budgets create-budget
  echo "created budget $name"
}

create_budget llm-obs-zero-spend 1 ACTUAL:0.01:ABSOLUTE_VALUE
create_budget llm-obs-monthly-10-usd 10 ACTUAL:50:PERCENTAGE ACTUAL:100:PERCENTAGE FORECASTED:100:PERCENTAGE
