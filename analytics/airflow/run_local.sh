#!/usr/bin/env bash
# Runs an Airflow command with all state in analytics/airflow/.home. Without arguments, starts the
# scheduler and the web UI on http://localhost:8080 until Ctrl+C.
#
#   GCP_PROJECT=<your-project-id> airflow/run_local.sh [airflow arguments...]
set -euo pipefail
cd "$(dirname "$0")"
: "${GCP_PROJECT:?must be set}"

export AIRFLOW_HOME="$PWD/.home"
export AIRFLOW__CORE__DAGS_FOLDER="$PWD/dags"
export AIRFLOW__CORE__LOAD_EXAMPLES=False
# The tasks run one after the other, so more workers would only use memory.
export AIRFLOW__CORE__PARALLELISM=1
export AIRFLOW__API__WORKERS=1
# The web UI and API answer on this machine only. The log servers of the workers listen on every
# address and accept only requests that Airflow signed.
export AIRFLOW__API__HOST=127.0.0.1
# macOS stops a forked process that looks up its proxy settings.
export no_proxy='*'
export PATH="$PWD/.venv/bin:$PATH"

exec airflow "${@:-standalone}"
