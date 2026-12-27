import { describe, expect, it } from 'vitest';
import { demoRecords } from '../../scripts/lib/demoRecords.ts';

const now = new Date('2026-01-02T00:00:00Z');
const options = { count: 200, now, spanMs: 86_400_000, seed: 1 };

describe('demoRecords', () => {
  it('marks every record as synthetic and invents no cost', () => {
    for (const record of demoRecords(options)) {
      expect(record).toMatchObject({ source: 'demo', costUsd: null });
      expect(record.prompt).toContain('Synthetic');
      expect(record.attempts.every(({ model }) => model === 'mock-model')).toBe(true);
    }
  });

  it('orders records by time inside the span', () => {
    const times = demoRecords(options).map(({ createdAt }) => createdAt.getTime());
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    expect(times[0]).toBeGreaterThanOrEqual(now.getTime() - options.spanMs);
    expect(times.at(-1)).toBeLessThanOrEqual(now.getTime());
  });

  it('contains failovers and failed requests, consistent with their attempts', () => {
    const records = demoRecords(options);
    expect(records.some(({ status, attemptCount }) => status === 'success' && attemptCount > 1)).toBe(true);
    expect(records.some(({ status }) => status === 'failed')).toBe(true);
    for (const { status, attempts, latencyMs, finalProvider } of records) {
      expect(attempts.at(-1)?.status).toBe(status === 'success' ? 'success' : 'error');
      expect(finalProvider).toBe(status === 'success' ? attempts.at(-1)?.provider : null);
      expect(latencyMs).toBe(attempts.reduce((total, attempt) => total + attempt.latencyMs, 0));
    }
  });
});
