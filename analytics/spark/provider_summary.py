"""Rebuilds the dbt model provider_summary with Spark, from the same exported file.

    spark/.venv/bin/python spark/provider_summary.py [--explain]
"""

import argparse
import json
from pathlib import Path

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F

ANALYTICS = Path(__file__).resolve().parent.parent
OUTPUT = Path(__file__).resolve().parent / "output" / "provider_summary.json"

# Declared rather than inferred: inference reads the file twice and turns a column that is null
# in every row into a string.
REQUEST_SCHEMA = """
    request_id string, run_id string, prompt_id string, created_at timestamp, status string,
    requested_provider string, queue_wait_ms long, latency_ms long, prompt_chars long,
    response_chars long,
    attempts array<struct<
        attempt_index: long, provider: string, model: string, status: string, error_type: string,
        http_status: long, latency_ms: long, input_tokens: long, output_tokens: long,
        cost_usd: double>>
"""
PRICE_SCHEMA = """
    provider string, model string, input_usd_per_mtok double, output_usd_per_mtok double,
    checked_on date, source_url string
"""

Z = 1.959964  # The same constant as in provider_summary.sql.
# One per core used. The default of 200 would create almost only empty partitions here.
SHUFFLE_PARTITIONS = 2


def called_attempts(requests: DataFrame, prices: DataFrame) -> DataFrame:
    """One row per provider call. Skipped attempts never reached a provider."""
    attempts = requests.select("run_id", "prompt_id", F.explode("attempts").alias("attempt")).select(
        "run_id", "prompt_id", "attempt.*"
    )
    is_error = F.col("status") == "error"
    # Comparing a missing error type gives null, which must count as "not a rate limit".
    is_rate_limited = F.coalesce(F.col("error_type") == "rate_limited", F.lit(False))
    return (
        attempts.where(F.col("status") != "skipped")
        # Broadcast: the price list has a few rows, so sending it to every task avoids a shuffle.
        .join(F.broadcast(prices), ["provider", "model"], "left")
        .withColumn("is_success", F.col("status") == "success")
        .withColumn("is_rate_limited", is_rate_limited)
        .withColumn("is_provider_error", is_error & ~is_rate_limited)
        .withColumn(
            "list_cost_usd",
            (
                F.col("input_tokens") * F.col("input_usd_per_mtok")
                + F.col("output_tokens") * F.col("output_usd_per_mtok")
            )
            / 1_000_000,
        )
    )


def summarize(calls: DataFrame) -> DataFrame:
    def of_successes(column: str):
        return F.when(F.col("is_success"), F.col(column))

    counts = calls.groupBy("provider", "model").agg(
        F.count("*").alias("attempts"),
        F.count_if("is_success").alias("successes"),
        F.count_if("is_rate_limited").alias("rate_limited"),
        F.count_if("is_provider_error").alias("provider_errors"),
        F.countDistinct("run_id").alias("days_sampled"),
        F.countDistinct("prompt_id").alias("prompts_sampled"),
        # The nearest rank, like the backend: always a latency that was measured. It needs all
        # values of a group in memory. For large groups, use percentile_approx.
        F.expr("percentile_disc(0.5) within group (order by if(is_success, latency_ms, null))")
        .cast("long")
        .alias("p50_latency_ms"),
        F.expr("percentile_disc(0.95) within group (order by if(is_success, latency_ms, null))")
        .cast("long")
        .alias("p95_latency_ms"),
        F.avg(of_successes("input_tokens")).alias("avg_input_tokens"),
        F.avg(of_successes("output_tokens")).alias("avg_output_tokens"),
        (F.avg("list_cost_usd") * 1000).alias("list_cost_usd_per_1000_requests"),
    )

    # The Wilson score interval. Null, not an error, when every call was rate limited.
    n, rate = F.col("judged_attempts"), F.col("error_rate")
    scale = 1 + F.try_divide(F.lit(Z * Z), n)
    center = (rate + F.try_divide(F.lit(Z * Z), 2 * n)) / scale
    half_width = Z * F.sqrt(F.try_divide(rate * (1 - rate), n) + F.try_divide(F.lit(Z * Z), 4 * n * n)) / scale
    return (
        counts.withColumn("judged_attempts", F.col("successes") + F.col("provider_errors"))
        .withColumn("error_rate", F.try_divide("provider_errors", "judged_attempts"))
        # greatest() and least() skip nulls and would turn an unknown bound into 0 or 1.
        .withColumn("error_rate_low", F.when(n > 0, F.greatest(F.lit(0.0), center - half_width)))
        .withColumn("error_rate_high", F.when(n > 0, F.least(F.lit(1.0), center + half_width)))
        .orderBy("provider", "model")
    )


def build_session() -> SparkSession:
    return (
        SparkSession.builder.master(f"local[{SHUFFLE_PARTITIONS}]")
        .appName("provider_summary")
        .config("spark.driver.memory", "1g")
        .config("spark.sql.shuffle.partitions", SHUFFLE_PARTITIONS)
        .config("spark.sql.session.timeZone", "UTC")
        .config("spark.ui.enabled", "false")
        # Without this, Spark listens on the network address of the machine.
        .config("spark.driver.bindAddress", "127.0.0.1")
        .config("spark.driver.host", "127.0.0.1")
        .getOrCreate()
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ANALYTICS / "data" / "benchmark_requests.ndjson")
    parser.add_argument("--explain", action="store_true", help="also print the plan that Spark ran")
    args = parser.parse_args()

    spark = build_session()
    spark.sparkContext.setLogLevel("ERROR")
    try:
        # FAILFAST: by default Spark turns a broken line into a row of nulls and carries on.
        requests = spark.read.schema(REQUEST_SCHEMA).option("mode", "FAILFAST").json(str(args.input))
        prices = spark.read.schema(PRICE_SCHEMA).csv(
            str(ANALYTICS / "seeds" / "list_prices.csv"), header=True, mode="FAILFAST"
        )
        summary = summarize(called_attempts(requests, prices))
        rows = [row.asDict() for row in summary.collect()]
        if args.explain:
            # After collect(), so that it shows the plan as adaptive execution finally ran it.
            summary.explain("formatted")
    finally:
        spark.stop()

    if not rows:
        raise SystemExit(f"{args.input} has no provider calls")
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(json.dumps(rows, indent=2) + "\n")
    print(f"wrote {len(rows)} rows to {OUTPUT}")


if __name__ == "__main__":
    main()
