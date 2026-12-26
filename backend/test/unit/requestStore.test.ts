import { describe, expect, it } from 'vitest';
import { InMemoryRequestStore, listAll, percentile } from '../../src/store/requestStore.ts';
import type { RequestRecord } from '../../src/types.ts';
import { record } from '../helpers.ts';

async function storeWith(...records: RequestRecord[]) {
  const store = new InMemoryRequestStore();
  for (const item of records) {
    await store.save(item);
  }
  return store;
}

describe('percentile', () => {
  it.each([
    [[], 95, null],
    [[7], 95, 7],
    [[4, 1, 3, 2], 50, 2],
    [Array.from({ length: 100 }, (_, i) => i + 1), 95, 95],
  ])('uses the nearest rank (%#)', (values, p, expected) => {
    expect(percentile(values, p)).toBe(expected);
  });
});

describe('InMemoryRequestStore', () => {
  it('follows cursors and filters by source in listAll', async () => {
    const benchmarks = Array.from({ length: 250 }, () => record({ source: 'benchmark' }));
    const store = await storeWith(...benchmarks, record());
    await expect(listAll(store, 'benchmark')).resolves.toHaveLength(250);
  });

  it('is isolated from later changes to saved and returned records', async () => {
    const original = record();
    const store = await storeWith(original);
    original.prompt = 'changed';
    const [listed] = (await store.list({ limit: 1 })).items;
    if (listed) listed.prompt = 'changed too';

    expect((await store.list({ limit: 1 })).items[0]?.prompt).toBe('hi');
  });
});
