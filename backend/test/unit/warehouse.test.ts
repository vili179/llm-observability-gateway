import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parsePrompts } from '../../scripts/lib/benchmarkRun.ts';
import { listPricesCsv, promptsCsv } from '../../scripts/lib/warehouseSeeds.ts';
import { InMemoryRequestStore, listAll } from '../../src/store/requestStore.ts';
import { toWarehouseRow } from '../../src/store/warehouseRow.ts';
import type { RequestRecord } from '../../src/types.ts';
import { attempt, record } from '../helpers.ts';

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), 'utf8');

async function exported(overrides: Partial<RequestRecord>) {
  const store = new InMemoryRequestStore();
  await store.save(record(overrides));
  const [stored] = await listAll(store);
  return toWarehouseRow(stored!);
}

describe('toWarehouseRow', () => {
  it('keeps the measurements', async () => {
    const row = await exported({
      requestId: 'r1',
      prompt: 'four',
      response: 'three',
      runId: 'day-1',
      promptId: 'factual-01',
      requestedProviders: ['a'],
      attempts: [attempt({ status: 'error', errorType: 'timeout', httpStatus: null, latencyMs: 7 }), attempt()],
    });
    expect(row).toMatchObject({
      request_id: 'r1',
      run_id: 'day-1',
      prompt_id: 'factual-01',
      created_at: '2026-01-01T00:00:00.000Z',
      requested_provider: 'a',
      prompt_chars: 4,
      response_chars: 5,
      attempts: [
        { attempt_index: 0, status: 'error', error_type: 'timeout', http_status: null, latency_ms: 7 },
        { attempt_index: 1, status: 'success', input_tokens: 10, output_tokens: 20, cost_usd: 0.5 },
      ],
    });
  });

  it('contains no prompt, response or provider error text', async () => {
    const row = await exported({
      prompt: 'SECRET-PROMPT',
      response: 'SECRET-RESPONSE',
      attempts: [attempt({ status: 'error', errorType: 'server_error', errorMessage: 'SECRET-ERROR' })],
    });
    expect(JSON.stringify(row)).not.toContain('SECRET');
  });

  it('names no single provider when the caller allowed several or any', async () => {
    expect((await exported({ requestedProviders: ['a', 'b'] })).requested_provider).toBeNull();
    expect((await exported({ requestedProviders: null })).requested_provider).toBeNull();
  });

  it('has exactly the fields of the BigQuery schema', async () => {
    interface Field {
      name: string;
      fields?: Field[];
    }
    const schema = JSON.parse(await read('../analytics/schema/benchmark_requests.schema.json')) as Field[];
    const row = await exported({});
    expect(schema.map(({ name }) => name)).toEqual(Object.keys(row));
    const attempts = schema.find(({ name }) => name === 'attempts');
    expect(attempts?.fields?.map(({ name }) => name)).toEqual(Object.keys(row.attempts[0]!));
  });
});

describe('dbt seeds', () => {
  it('match the prompts and prices of the backend (run "npm run seeds:generate" after a change)', async () => {
    expect(await read('../analytics/seeds/prompts.csv')).toBe(promptsCsv(parsePrompts(await read('benchmark/prompts.json'))));
    expect(await read('../analytics/seeds/list_prices.csv')).toBe(listPricesCsv(await read('config/prices.json')));
  });

  it('splits the price key at the first colon only', () => {
    const price = { inputPerMTok: 1, outputPerMTok: 2, source: 'https://example.com' };
    const csv = listPricesCsv(JSON.stringify({ checkedOn: '2026-01-01', prices: { 'a:model:free': price } }));
    expect(csv).toContain('\na,model:free,1,2,2026-01-01,https://example.com\n');
  });
});
