# Tableau dashboard build sheet

**Status: not built yet.** The data is complete. The steps follow Tableau's documentation as of 2026-12-26. They have not been tried in Tableau Public, and the points marked "not confirmed" may look different there.

**Question:** Which provider and model pair balanced latency, reliability and cost best in this sample?

**Title:** the answer to that question in one sentence, written from the three-day data. The sheet names below describe the measure. On the dashboard, give each view a title that states its finding and keep the measure as the subtitle.

| View | Question it answers | Data source |
| --- | --- | --- |
| 1. Latency | How long did a successful call take, and how much did that vary? | `fct_attempts.csv` |
| 2. Error rate | How often did a call fail, and how sure can we be with this sample? | `provider_summary.csv` |
| 3. Latency against cost | What does a typical answer cost and how long does it take? | `provider_summary.csv` |

Everything on Tableau Public is public, and anyone can [download the data](https://help.tableau.com/current/pro/desktop/en-us/publish_workbooks_tableaupublic.htm). The two files hold measurements only: no prompts, no answers and no error messages.

## 1. Connect to the data

1. Create the files. From `analytics/`, with `GCP_PROJECT` set, run `scripts/export_tableau.sh`.
2. In Tableau Public, open **My Profile > Create a Viz**. In the **Files** tab, choose **Upload from Computer** and pick `exports/fct_attempts.csv` ([source](https://help.tableau.com/current/pro/desktop/en-us/creator_connect.htm)).
3. Open a sheet and add the second file, `exports/provider_summary.csv`, with the **New Data Source** icon in the toolbar ([source](https://trailhead.salesforce.com/content/learn/modules/data-storytelling-tableau-public/connect-to-data-and-publish-a-viz)). Keep the two sources separate: do not join them, because one has a row per call and the other a row per pair.
4. Check the field types. `Is Success` must be a boolean. `Latency Ms`, `Error Rate` and the cost must be numbers.

`Pair` and `Failed Calls` are already in the files. Create one calculated field in `provider_summary` with **Analysis > Create Calculated Field** ([source](https://help.tableau.com/current/pro/desktop/en-us/calculations_calculatedfields_create.htm)):

| Name | Formula |
| --- | --- |
| `Interval Width` | `[Error Rate High] - [Error Rate Low]` |

If Tableau shows a field under its original name, such as `error_rate_high`, use that name in the formula.

## 2. View 1: latency

One dot per successful call. A box plot would also fit, but Tableau offers it [only in the desktop app](https://help.tableau.com/current/pro/desktop/en-us/reference_lines.htm), not on the web. The dots also show the sample size directly.

| Place | Field or setting |
| --- | --- |
| Columns | `SUM(Latency Ms)` |
| Rows | `Pair` |
| Mark type | Circle, opacity about 40% |
| Detail | `Run Id` and `Prompt Id`, which give one dot per call |
| Color | `Pair` |
| Filters | `Is Success` = True |
| Filter shown to the reader | `Prompt Category`, for this view only |

1. From the **Analytics** pane, drag **Reference Line** onto the view, drop it on **Cell** and choose **Median**.
2. Edit the axis: logarithmic scale, title "Latency in ms, log scale". The slowest calls would otherwise squeeze the fast ones together.
3. Name the sheet "Latency of successful calls".

The category filter cannot apply to the other views, because `provider_summary` is not split by category. Say so next to the filter.

## 3. View 2: error rate with its interval

A dot for the rate and a bar for its 95% interval.

| Place | Field or setting |
| --- | --- |
| Columns | `SUM(Error Rate Low)`, then `SUM(Error Rate)` |
| Rows | `Pair` |
| Marks of `Error Rate Low` | Gantt Bar, with `SUM(Interval Width)` on **Size**, in light grey |
| Marks of `Error Rate` | Circle, with `Failed Calls` on **Label** |

1. Right-click `SUM(Error Rate)` on Columns and select **Dual Axis**. Then right-click the second axis and select **Synchronize Axis** ([source](https://help.tableau.com/current/pro/desktop/en-us/multiple_measures.htm)). Without this step, the dots and the bars use different scales and the chart is wrong.
2. Hide the second axis. Format the first one as a percentage that starts at 0.
3. Name the sheet "Error rate with 95% interval".

Overlapping bars do not prove that two pairs are equally reliable. Whatever the bars show, do not credit the provider: each one ran a different model, so the data cannot separate the two.

## 4. View 3: latency against cost

| Place | Field or setting |
| --- | --- |
| Columns | `SUM(List Cost Usd Per 1000 Requests)` |
| Rows | `SUM(P50 Latency Ms)` |
| Mark type | Circle, all the same size |
| Color and Label | `Pair` |

1. Start both axes at 0. Titles: "List cost in USD per 1,000 requests" and "Median latency in ms".
2. Name the sheet "Median latency against list cost". Lower left is better.

## 5. Check the numbers

Compare the views with `exports/provider_summary.csv` before publishing. The correct values are:

| Pair | Dots in view 1 | Failed | 95% interval | p50 | List cost per 1,000 |
| --- | --- | --- | --- | --- | --- |
| groq / openai/gpt-oss-20b | 105 | 0 of 105 | 0% to 3.5% | 397 ms | 0.050 USD |
| gemini / gemini-3.5-flash-lite | 102 | 3 of 105 | 1.0% to 8.1% | 767 ms | 0.033 USD |
| openrouter / nvidia/nemotron-3.5-lightning:free | 98 | 7 of 105 | 3.3% to 13.1% | 5,118 ms | 0.034 USD |

The median line in view 1 can differ slightly from `p50_latency_ms`. BigQuery returns one of the measured values, and other tools average the two middle ones when the count is even.

## 6. Dashboard and caption

1. Click **New Dashboard** and set a fixed size, for example 1,200 by 900.
2. Put view 1 across the top with its category filter. Put views 2 and 3 side by side below it.
3. Use the same color for a pair in all three views.
4. Add a text object with the caption:

> 315 calls between 2026-12-26 and 2026-12-28: 105 per pair, with the same 35 prompts each day, from one laptop and one at a time. Latency covers successful calls only. No call was rate-limited. Costs are estimates at list prices from 2026-12-26, not billed amounts. Groq and OpenRouter calls used free tiers. Each provider ran a different model, so this compares pairs, not providers.

5. Set the titles. Name pairs, not providers, because each provider ran a different model.

   | Place | Title |
   | --- | --- |
   | Dashboard | The fastest pair in this sample had no failures but the highest list cost |
   | View 1 | Typical answers took 0.4 s on Groq, 0.8 s on Gemini and 5.1 s on OpenRouter |
   | View 2 | Failures ranged from 0 to 7 of 105 calls |
   | View 3 | Halving the median latency from 767 to 397 ms raised the list cost by half |

## 7. Before publishing

- [ ] The data covers all three days, and `Days Sampled` is 3 for each pair.
- [ ] Every number matches the CSV files.
- [ ] Nothing on the dashboard says "best provider" without "in this sample".
- [ ] The public profile shows only what you want strangers to see.
