"""Rebuilds the benchmark tables in BigQuery: export, load, build the models, test the data.

Every task replaces its whole output, so a retry or a second run gives the same tables.
The tasks use the environment of the Airflow process and the local Google Cloud login. This file
holds no secret.
"""

from datetime import timedelta
from pathlib import Path

from airflow.providers.standard.operators.bash import BashOperator
from airflow.sdk import DAG

ANALYTICS = Path(__file__).resolve().parents[2]

with DAG(
    dag_id="benchmark_analytics",
    description="MongoDB to BigQuery to dbt",
    schedule=None,  # Started by hand: new data arrives only after a benchmark run.
    catchup=False,
    # Two runs at the same time would replace each other's tables half way.
    max_active_runs=1,
    default_args={
        "retries": 2,
        "retry_delay": timedelta(seconds=30),
        "execution_timeout": timedelta(minutes=10),
        "cwd": str(ANALYTICS),
    },
) as dag:
    export = BashOperator(
        task_id="export_benchmark",
        # Fails when there are no records, so an empty database cannot empty the table.
        bash_command="npm --prefix ../backend run export:benchmark",
    )

    load = BashOperator(
        task_id="load_to_bigquery",
        # --replace makes the load idempotent: it overwrites the table and never appends.
        bash_command="""
            bq --project_id="${GCP_PROJECT:?must be set}" --location=US load --replace \
              --source_format=NEWLINE_DELIMITED_JSON \
              llm_obs_raw.benchmark_requests \
              data/benchmark_requests.ndjson \
              schema/benchmark_requests.schema.json
        """,
    )

    build_models = BashOperator(
        task_id="dbt_build_models",
        bash_command=".venv/bin/dbt build --exclude-resource-type test",
    )

    test_data = BashOperator(
        task_id="dbt_test",
        bash_command=".venv/bin/dbt test",
        # A failed data test means wrong data. Running it again does not change the data.
        retries=0,
    )

    export >> load >> build_models >> test_data
