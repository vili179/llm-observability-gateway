# Benchmark analytics

This dbt project models the benchmark records in BigQuery.

As of 2026-12-28, the project has run on BigQuery with all three benchmark days, 315 records. All 31 data tests passed. Counts, error rates, latency percentiles and average tokens in `provider_summary` match the [summary that the backend prints](../docs/results/benchmark.md).

## Data flow

```mermaid
flowchart LR
  mongo[(MongoDB)] -- export:benchmark --> file[NDJSON file]
  file -- bq load --> raw[llm_obs_raw.benchmark_requests]
  raw --> requests[stg_requests]
  raw --> attempts[stg_attempts]
  requests --> facts[fct_attempts]
  attempts --> facts
  seeds[seeds: prompts, list_prices] --> facts
  facts --> summary[provider_summary]
```

The export holds measurements only. Prompts, answers and provider error messages stay in MongoDB. A [unit test](../backend/test/unit/warehouse.test.ts) checks this.

## Set up once

You need Python 3.13, the Google Cloud CLI and a Google Cloud project. Run every command below from `analytics/`.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
gcloud auth login
gcloud auth application-default login
export GCP_PROJECT=<your-project-id>
bq --project_id="$GCP_PROJECT" --location=US mk --dataset llm_obs_raw
```

## Load and build

The records of all three days are in [`data/benchmark_requests.ndjson`](data/benchmark_requests.ndjson), so you can skip the export. To export your own benchmark from MongoDB, with the settings in `backend/.env`:

```bash
npm --prefix ../backend run export:benchmark
```

Load the file. `--replace` overwrites the table, so loading twice does not duplicate rows.

```bash
bq --project_id="$GCP_PROJECT" --location=US load --replace \
  --source_format=NEWLINE_DELIMITED_JSON \
  llm_obs_raw.benchmark_requests \
  data/benchmark_requests.ndjson \
  schema/benchmark_requests.schema.json
```

Build the seeds, views, tables and tests:

```bash
.venv/bin/dbt build
```

In the BigQuery sandbox, which needs no billing account, tables and views expire after 60 days. Load and build again to recreate them.

## Export for Tableau

This writes `exports/fct_attempts.csv` and `exports/provider_summary.csv`. It fails if a file has a different number of rows than its table. The [published dashboard](https://public.tableau.com/app/profile/vili.dai/viz/LLMgatewayprovidercomparison/Providercomparison) uses these two files.

```bash
scripts/export_tableau.sh
```

## The same steps in Airflow

[`airflow/`](airflow/README.md) runs export, load, build and test as one local DAG with retries.

## The same summary in Spark

[`spark/`](spark/README.md) rebuilds `provider_summary` with PySpark on one machine and compares it with the dbt result.

## Models

| Model | One row per | Use it for |
|---|---|---|
| `stg_requests` | request | request timing and text lengths |
| `stg_attempts` | provider attempt | the attempts as recorded |
| `fct_attempts` | provider attempt | any breakdown, for example by prompt category |
| `provider_summary` | provider and model | error rate with its interval, latency, tokens and list cost |

- Rate limits are counted apart from provider errors and stay out of the error rate. They reflect our quota or upstream throttling.
- The error rate has a 95% Wilson interval, because the sample is small.
- Costs are estimates at list prices, not billed amounts.

## Seeds

The two seeds are generated from files that the backend owns. After a change to the prompts or prices, regenerate them. A backend test fails if they differ.

```bash
npm --prefix ../backend run seeds:generate
```
