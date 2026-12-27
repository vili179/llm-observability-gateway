import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidCursorError, listAll } from '../../src/store/requestStore.ts';
import type { RequestStore } from '../../src/store/requestStore.ts';
import type { RequestRecord } from '../../src/types.ts';
import { attempt, record } from '../helpers.ts';

const SINCE = new Date('2026-01-01T00:00:00Z');
const at = (time: string) => new Date(`2026-01-01T${time}Z`);

/**
 * Behaviour every RequestStore must share. Running it against both stores is what makes
 * the in-memory one a trustworthy stand-in for MongoDB in the unit tests.
 */
export function describeStoreContract(name: string, createEmptyStore: () => Promise<RequestStore>): void {
  describe(`${name} store contract`, () => {
    let store: RequestStore;

    beforeEach(async () => {
      store = await createEmptyStore();
      await store.ping();
    });

    async function save(...records: RequestRecord[]) {
      // One at a time, because the insertion order is what the paging tests check.
      for (const item of records) {
        await store.save(item);
      }
    }

    const ids = (items: RequestRecord[]) => items.map((item) => item.requestId);

    it('returns saved records unchanged, newest first', async () => {
      const older = record({ requestId: 'older', attempts: [attempt({ status: 'error' }), attempt()] });
      const newer = record({ requestId: 'newer', runId: 'run-1', requestedProviders: ['a'] });
      await save(older, newer);

      const { items, nextCursor } = await store.list({ limit: 10 });

      expect(items.map(({ id: _id, ...rest }) => rest)).toEqual([newer, older]);
      expect(nextCursor).toBeNull();
    });

    it('neither repeats nor skips records while new ones arrive', async () => {
      await save(...['r1', 'r2', 'r3', 'r4'].map((requestId) => record({ requestId })));
      const first = await store.list({ limit: 2 });
      await save(record({ requestId: 'r5' }));
      const second = await store.list({ limit: 2, before: first.nextCursor ?? undefined });

      expect(ids(first.items)).toEqual(['r4', 'r3']);
      expect(ids(second.items)).toEqual(['r2', 'r1']);
      expect(second.nextCursor).toBeNull();
    });

    it('rejects a malformed cursor', async () => {
      await expect(store.list({ limit: 1, before: 'nope' })).rejects.toBeInstanceOf(InvalidCursorError);
    });

    it('filters lists and stats by source', async () => {
      await save(
        record({ requestId: 'b1', source: 'benchmark' }),
        record({ requestId: 'api' }),
        record({ requestId: 'b2', source: 'benchmark' }),
      );

      expect(ids(await listAll(store, 'benchmark'))).toEqual(['b2', 'b1']);
      const stats = await store.stats({ since: SINCE, bucketMinutes: 5, source: 'benchmark' });
      expect(stats.totals.requests).toBe(2);
    });

    it('totals requests, failures, failovers, tokens and cost since a point in time', async () => {
      await save(
        record({ createdAt: new Date(SINCE.getTime() - 1) }),
        record({ createdAt: SINCE, latencyMs: 100 }),
        record({ latencyMs: 300, attempts: [attempt({ status: 'error' }), attempt()] }),
        record({ latencyMs: 200, costUsd: null }),
        record({
          status: 'failed',
          latencyMs: 400,
          attempts: [attempt({ status: 'error' })],
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          costUsd: null,
        }),
      );

      const { since, totals } = await store.stats({ since: SINCE, bucketMinutes: 5 });

      expect(since).toEqual(SINCE);
      expect(totals).toEqual({
        requests: 4,
        failed: 1,
        errorRate: 0.25,
        failovers: 1,
        avgLatencyMs: 250,
        p95LatencyMs: expect.any(Number),
        inputTokens: 30,
        outputTokens: 60,
        // The failed request only. A failed attempt before a success does not count.
        requestsWithUnknownTokens: 1,
        costUsd: 1,
        requestsWithUnknownCost: 2,
      });
    });

    it('counts a request as unknown when either token count is missing', async () => {
      await save(
        record(),
        record({ outputTokens: null, totalTokens: null }),
        record({ inputTokens: null, outputTokens: null, totalTokens: null }),
      );
      const { totals } = await store.stats({ since: SINCE, bucketMinutes: 5 });
      expect(totals).toMatchObject({ inputTokens: 20, outputTokens: 20, requestsWithUnknownTokens: 2 });
    });

    it('computes p95 latency', async () => {
      await save(...Array.from({ length: 20 }, (_, i) => record({ latencyMs: (i + 1) * 100 })));
      const { totals } = await store.stats({ since: SINCE, bucketMinutes: 5 });
      // The nearest rank is 1900. MongoDB's $percentile is a t-digest estimate that keeps memory
      // bounded instead of sorting every value, so its neighbours are correct answers too.
      expect([1_800, 1_900, 2_000]).toContain(totals.p95LatencyMs);
    });

    it('keeps skipped attempts out of provider latency and errors', async () => {
      const skipped = attempt({ provider: 'b', status: 'skipped', errorType: 'breaker_open', latencyMs: 0 });
      await save(
        record({ attempts: [skipped, attempt({ latencyMs: 100 })] }),
        record({
          attempts: [
            attempt({ provider: 'b', status: 'error', latencyMs: 500 }),
            attempt({ latencyMs: 300 }),
          ],
        }),
        record({ attempts: [attempt({ ...skipped, provider: 'c' }), attempt({ latencyMs: 200 })] }),
      );

      const { providers } = await store.stats({ since: SINCE, bucketMinutes: 5 });

      expect(providers).toEqual([
        { provider: 'a', attempts: 3, errors: 0, skipped: 0, errorRate: 0, avgLatencyMs: 200, p95LatencyMs: expect.any(Number) },
        { provider: 'b', attempts: 1, errors: 1, skipped: 1, errorRate: 1, avgLatencyMs: 500, p95LatencyMs: 500 },
        { provider: 'c', attempts: 0, errors: 0, skipped: 1, errorRate: null, avgLatencyMs: null, p95LatencyMs: null },
      ]);
    });

    it('groups the timeline into ascending buckets', async () => {
      await save(
        record({ createdAt: at('00:09:59.999'), latencyMs: 300 }),
        record({ createdAt: at('00:05:00'), latencyMs: 100, status: 'failed', totalTokens: null }),
        record({ createdAt: at('00:04:59.999'), latencyMs: 50 }),
      );

      const { timeline } = await store.stats({ since: SINCE, bucketMinutes: 5 });

      expect(timeline).toEqual([
        { bucketStart: at('00:00:00'), requests: 1, failed: 0, avgLatencyMs: 50, totalTokens: 30, requestsWithUnknownTokens: 0 },
        { bucketStart: at('00:05:00'), requests: 2, failed: 1, avgLatencyMs: 200, totalTokens: 30, requestsWithUnknownTokens: 1 },
      ]);
    });

    it('reports null, not 0, for rates and averages without data', async () => {
      await expect(store.stats({ since: SINCE, bucketMinutes: 5 })).resolves.toEqual({
        since: SINCE,
        totals: {
          requests: 0,
          failed: 0,
          errorRate: null,
          failovers: 0,
          avgLatencyMs: null,
          p95LatencyMs: null,
          inputTokens: 0,
          outputTokens: 0,
          requestsWithUnknownTokens: 0,
          costUsd: 0,
          requestsWithUnknownCost: 0,
        },
        providers: [],
        timeline: [],
      });
    });

    it('deletes everything and reports how many', async () => {
      await save(record(), record());
      await expect(store.deleteAll()).resolves.toBe(2);
      await expect(store.list({ limit: 1 })).resolves.toEqual({ items: [], nextCursor: null });
    });
  });
}
