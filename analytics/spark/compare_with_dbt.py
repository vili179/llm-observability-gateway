"""Compares the Spark summary with the table that dbt built in BigQuery. Reads only.

    GCP_PROJECT=<your-project-id> python3 spark/compare_with_dbt.py

Load the same export into BigQuery and run `dbt build` first. Exits with 1 on any mismatch.
"""

import json
import math
import os
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

SPARK_DIR = Path(__file__).resolve().parent
SPARK_SUMMARY = SPARK_DIR / "output" / "provider_summary.json"
EXPORT = SPARK_DIR.parent / "data" / "benchmark_requests.ndjson"

EXACT = [
    "attempts", "successes", "rate_limited", "provider_errors", "judged_attempts",
    "days_sampled", "prompts_sampled",
]
# Both engines add floating point numbers in no fixed order, so the last digits may differ.
CLOSE = [
    "avg_input_tokens", "avg_output_tokens", "list_cost_usd_per_1000_requests",
    "error_rate", "error_rate_low", "error_rate_high",
]
RELATIVE_TOLERANCE = 1e-9
PERCENTILES = {"p50_latency_ms": 0.50, "p95_latency_ms": 0.95}


def read_dbt_summary(project: str) -> list[dict]:
    columns = ", ".join(["provider", "model", *EXACT, *CLOSE, *PERCENTILES])
    result = subprocess.run(
        ["bq", "--quiet", "--headless", f"--project_id={project}", "--location=US", "query",
         "--use_legacy_sql=false", "--format=json", "--max_rows=1000",
         f"select {columns} from llm_obs.provider_summary"],
        check=True, stdout=subprocess.PIPE, text=True,
    )
    return json.loads(result.stdout)


def read_success_latencies() -> dict[tuple[str, str], list[int]]:
    latencies = defaultdict(list)
    with EXPORT.open() as file:
        for line in file:
            for attempt in json.loads(line)["attempts"]:
                if attempt["status"] == "success":
                    latencies[attempt["provider"], attempt["model"]].append(attempt["latency_ms"])
    return {key: sorted(values) for key, values in latencies.items()}


def rank_distance(ordered: list[int], value: int, percentile: float) -> float:
    """How many positions `value` is away from the nearest rank. Infinite if it was never measured."""
    ranks = [rank for rank, measured in enumerate(ordered, start=1) if measured == value]
    nearest = math.ceil(percentile * len(ordered))
    return min((abs(rank - nearest) for rank in ranks), default=math.inf)


def number(value) -> float | None:
    # bq prints every number as a string.
    return None if value is None else float(value)


def compare(spark: dict, dbt: dict, latencies: list[int]) -> list[str]:
    problems = []
    for column in EXACT:
        if number(spark[column]) != number(dbt[column]):
            problems.append(f"{column}: Spark {spark[column]}, dbt {dbt[column]}")
    for column in CLOSE:
        ours, theirs = number(spark[column]), number(dbt[column])
        same = ours is theirs if None in (ours, theirs) else math.isclose(
            ours, theirs, rel_tol=RELATIVE_TOLERANCE, abs_tol=1e-12
        )
        if not same:
            problems.append(f"{column}: Spark {ours}, dbt {theirs}")
    for column, percentile in PERCENTILES.items():
        ours, theirs = number(spark[column]), number(dbt[column])
        if ours is None and theirs is None:
            continue
        # Spark must return the nearest rank itself. approx_quantiles is approximate and may pick a
        # neighbour: accepted within one position, or 1% of the sample, and always printed.
        if ours is None or rank_distance(latencies, ours, percentile) != 0:
            problems.append(f"{column}: Spark {ours} is not the nearest rank")
        distance = math.inf if theirs is None else rank_distance(latencies, theirs, percentile)
        if distance > max(1, 0.01 * len(latencies)):
            problems.append(f"{column}: dbt {theirs} is {distance} positions from the nearest rank")
        elif distance > 0:
            print(f"  note: {column}: Spark {ours}, dbt {theirs}, {distance} position(s) apart, accepted")
    return problems


def main() -> None:
    project = os.environ.get("GCP_PROJECT") or sys.exit("GCP_PROJECT must be set")
    spark = {(row["provider"], row["model"]): row for row in json.loads(SPARK_SUMMARY.read_text())}
    dbt = {(row["provider"], row["model"]): row for row in read_dbt_summary(project)}
    if not spark or spark.keys() != dbt.keys():
        sys.exit(f"different groups: Spark {sorted(spark)}, dbt {sorted(dbt)}")

    latencies = read_success_latencies()
    failed = False
    for key in sorted(spark):
        problems = compare(spark[key], dbt[key], latencies.get(key, []))
        failed = failed or bool(problems)
        print(f"{'MISMATCH' if problems else 'ok'}  {' / '.join(key)}, {spark[key]['attempts']} attempts")
        for problem in problems:
            print(f"  {problem}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
