import { median, round } from './loadtest.ts';
import type { LoadResult } from './loadtest.ts';

export interface RoundResult {
  scenario: string;
  round: number;
  result: LoadResult;
}

const METRICS: { title: string; digits: number; of: (result: LoadResult) => number }[] = [
  { title: 'Requests', digits: 0, of: (result) => result.requests },
  { title: 'Requests/s', digits: 1, of: (result) => result.requestsPerSecond },
  { title: 'Success rate', digits: 4, of: (result) => known(result.successRate) },
  { title: 'Used failover', digits: 4, of: (result) => result.usedFailover / result.requests },
  { title: 'Breaker skipped', digits: 4, of: (result) => result.breakerSkipped / result.requests },
  { title: 'p50 ms', digits: 1, of: (result) => known(result.latencyMs.p50) },
  { title: 'p95 ms', digits: 1, of: (result) => known(result.latencyMs.p95) },
  { title: 'p99 ms', digits: 1, of: (result) => known(result.latencyMs.p99) },
];

function known(value: number | null): number {
  if (value === null) throw new Error('a round without any request cannot be reported');
  return value;
}

/** Needs scenarios A to D. Headlines are differences between medians, not medians of differences. */
export function renderReport(rounds: readonly RoundResult[]): string {
  const sorted = rounds.toSorted((a, b) => a.scenario.localeCompare(b.scenario) || a.round - b.round);
  const byScenario = Map.groupBy(sorted, ({ scenario }) => scenario);
  const medianOf = (scenario: string, of: (result: LoadResult) => number) =>
    median((byScenario.get(scenario) ?? []).map(({ result }) => of(result)));
  const successRate = (scenario: string) => `${(medianOf(scenario, (r) => known(r.successRate)) * 100).toFixed(1)}%`;
  const p95 = (scenario: string) => medianOf(scenario, (r) => known(r.latencyMs.p95));
  const overBaseline = (scenario: string) => `${round(p95(scenario) - p95('A'), 1).toFixed(1)} ms`;

  return [
    '## Headline numbers',
    '',
    `- Success rate without and with failover: **${successRate('B')} and ${successRate('C')}** (B and C).`,
    `- p95 overhead of failover: **${overBaseline('C')}** (C minus A).`,
    `- p95 overhead of failover with the breaker on: **${overBaseline('D')}** (D minus A).`,
    '',
    '## Median per scenario, with the range across rounds',
    '',
    ...table(
      ['Scenario', ...METRICS.map(({ title }) => title)],
      [...byScenario].map(([scenario, results]) => [
        scenario,
        ...METRICS.map(({ digits, of }) => {
          const values = results.map(({ result }) => of(result));
          const [low, high] = [Math.min(...values), Math.max(...values)];
          return `${median(values).toFixed(digits)} (${low.toFixed(digits)} to ${high.toFixed(digits)})`;
        }),
      ]),
    ),
    '',
    '## Every round',
    '',
    ...table(
      ['Scenario', 'Round', ...METRICS.map(({ title }) => title), 'By HTTP status'],
      sorted.map(({ scenario, round: number, result }) => [
        scenario,
        String(number),
        ...METRICS.map(({ digits, of }) => of(result).toFixed(digits)),
        Object.entries(result.byHttpStatus).map(([status, count]) => `${status}: ${count}`).join(', '),
      ]),
    ),
  ].join('\n');
}

function table(header: string[], rows: string[][]): string[] {
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map((_, index) => (index === 0 ? '---' : '--:'))), ...rows.map(line)];
}
