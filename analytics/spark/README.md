# Spark version of `provider_summary`

[`provider_summary.py`](provider_summary.py) rebuilds the dbt model [`provider_summary`](../models/marts/provider_summary.sql) with PySpark, from the same exported file, on one machine.

**This project does not need Spark.** The [exported file](../data/benchmark_requests.ndjson) has 315 rows, and dbt on BigQuery is enough. The job shows the same logic in Spark and checks one engine against the other. It has not run on a cluster.

Spark would be worth it if the raw records no longer fit on one machine, if they were in files in object storage and not in a warehouse, or if a step needed Python code that SQL cannot express.

## Run

You need Python 3.13 and Java 21. The `JAVA_HOME` line is for Java from Homebrew on macOS. Run from `analytics/`:

```bash
python3 -m venv spark/.venv
spark/.venv/bin/pip install -r spark/requirements.txt
export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
spark/.venv/bin/python spark/provider_summary.py --explain
```

Then compare the result with the table in BigQuery, built by dbt from the same export:

```bash
GCP_PROJECT=<your-project-id> python3 spark/compare_with_dbt.py
```

| Columns | Rule |
|---|---|
| Counts | equal |
| Averages, cost, error rate, interval | equal within a relative difference of 1e-9 |
| Latency percentiles | Spark returns the nearest rank exactly. dbt may be one position away, or 1% of the sample, and any difference is printed |

The percentile rule differs because `approx_quantiles` in BigQuery is approximate, and `percentile_disc` in Spark is exact.

**On 2026-12-28, with all three benchmark days**, all three providers matched and the percentiles were equal.

## Where it shuffles

The row counts are from the run on 2026-12-26, with 105 attempts.

Read from the plan that `--explain` prints after the run. A shuffle moves rows between tasks, so that rows with the same key meet.

| Step | Shuffle | Rows moved |
|---|---|--:|
| Join the price list | none: it is small, so Spark broadcasts it to every task | 0 |
| Remove duplicates for the two `countDistinct` columns | by provider, model, run and prompt | 111 |
| Aggregate per provider and model | by provider and model | 3 |
| Sort the result | by range of provider and model | 3 |

- The first shuffle moves 111 rows for 105 attempts. Spark copies each row once per distinct count and once for the other aggregates, and combines equal copies before it moves them.
- Each shuffle is planned with 2 partitions, one per core that the job uses. The default of 200 would create almost only empty ones. At run time, adaptive execution merged the 2 into 1.
- With much more data, the exact percentiles would be the first problem, because they keep all latencies of a provider in one task. `percentile_approx` avoids that.
