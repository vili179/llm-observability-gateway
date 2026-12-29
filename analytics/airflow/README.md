# Local Airflow pipeline

[`benchmark_analytics.py`](dags/benchmark_analytics.py) runs the steps from the [analytics README](../README.md) as one DAG, on one machine and started by hand:

```mermaid
flowchart LR
  export_benchmark --> load_to_bigquery --> dbt_build_models --> dbt_test
```

**At this size, a shell script or a cron job would do.** The DAG shows explicit dependencies, retries and a history of runs. Airflow would be worth it with many pipelines that depend on each other, regular runs, or backfills.

## Design

- **A repeated run gives the same tables.** The export rewrites its file, `bq load --replace` overwrites the raw table, and dbt recreates its tables. Only one run is active at a time.
- **Two retries, 30 seconds apart**, for steps that can fail for a short time, such as a network call. `dbt_test` has none, because running a data test again does not change the data.
- **An empty database stops the first task**, so it cannot empty the table in BigQuery.
- **The tests run after all models are built.** A failed test marks the run as failed, but the new tables are already in place. A plain `dbt build` tests each model before it builds the next one.
- **No secrets in the DAG.** The tasks use the local Google Cloud login and `backend/.env`.

## Run

You need the setup from the [analytics README](../README.md), MongoDB with the benchmark records, and the Node version in [`.nvmrc`](../../.nvmrc) on the `PATH`. Run from `analytics/`. The constraints file pins every dependency to the versions that this Airflow release was tested with.

```bash
python3.13 -m venv airflow/.venv
airflow/.venv/bin/pip install -r airflow/requirements.txt \
  --constraint https://raw.githubusercontent.com/apache/airflow/constraints-3.4.1/constraints-3.13.txt
export GCP_PROJECT=<your-project-id>
airflow/run_local.sh
```

Open http://localhost:8080, unpause `benchmark_analytics` and trigger it. The first start prints the password for the user `admin`. All state is in `airflow/.home`, which git ignores.

## What was checked

On 2026-12-26, with the first of three benchmark days (105 requests):

| Check | Result |
|---|---|
| Full run | all 4 tasks succeeded, and 31 of 31 data tests passed |
| `bq load` made to fail once | the task failed, ran again after 30 seconds and succeeded, and the run continued |
| Second run on the same data | same row counts and same content in `fct_attempts` |
| A data test made to fail | `dbt_test` failed without a retry, and the run was marked as failed |
