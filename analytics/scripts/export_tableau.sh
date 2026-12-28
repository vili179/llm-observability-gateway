#!/usr/bin/env bash
# Exports the two marts from BigQuery as CSV files for Tableau. Reads only.
#
#   GCP_PROJECT=<your-project-id> scripts/export_tableau.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${GCP_PROJECT:?must be set}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Columns are listed one by one, so that a column added to a mart later is not published by accident.
# The labels are built here, because Tableau would need the same calculated field in both files.
pair="concat(provider, ' / ', model) as pair"
fct_attempts="$pair, run_id, prompt_id, prompt_category, requested_at, provider, model, status, error_type,
  http_status, latency_ms, input_tokens, output_tokens, was_called, is_success, is_rate_limited,
  is_provider_error, list_cost_usd"
provider_summary="$pair, provider, model, attempts, successes, rate_limited, provider_errors, judged_attempts,
  days_sampled, prompts_sampled, p50_latency_ms, p95_latency_ms, avg_input_tokens, avg_output_tokens,
  list_cost_usd_per_1000_requests, error_rate, error_rate_low, error_rate_high,
  format('%d of %d', provider_errors, judged_attempts) as failed_calls"

query() {
  # Without --max_rows, bq silently returns the first 100 rows only.
  bq --quiet --headless --project_id="$GCP_PROJECT" --location=US query \
    --use_legacy_sql=false --format=csv --max_rows=100000 "$1"
}

# export_table <table> <columns> <order>
export_table() {
  local table=$1 expected actual
  query "select $2 from llm_obs.$table order by $3" >"$work/$table.csv"
  expected=$(query "select count(*) from llm_obs.$table" | tail -n 1)
  # A real CSV parser, because a quoted value may contain a line break.
  actual=$(python3 -c 'import csv, sys; print(sum(1 for _ in csv.DictReader(sys.stdin)))' <"$work/$table.csv")
  if [ "$expected" -eq 0 ] || [ "$actual" -ne "$expected" ]; then
    echo "error: $table has $expected rows in BigQuery but $actual in the export" >&2
    exit 1
  fi
  echo "exports/$table.csv: $actual rows"
}

export_table fct_attempts "$fct_attempts" "requested_at, provider"
export_table provider_summary "$provider_summary" "provider, model"

# Moved at the end, so that a failed run never leaves one new file next to one old file.
mkdir -p exports
mv "$work"/*.csv exports/
