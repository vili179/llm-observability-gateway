import type { Attempt, ProviderStats, RequestRecord, Source, Stats, TimelinePoint } from '../types.ts';

export type StoredRequest = RequestRecord & { id: string };

export interface ListOptions {
  limit: number;
  /** The nextCursor of the previous page. */
  before?: string | undefined;
  source?: Source | undefined;
}

export interface ListResult {
  /** Newest first. */
  items: StoredRequest[];
  nextCursor: string | null;
}

export interface StatsOptions {
  since: Date;
  /** Must divide a day evenly (1, 5, 15, 60...), or stores may align buckets differently. */
  bucketMinutes: number;
  source?: Source | undefined;
}

export class InvalidCursorError extends Error {
  constructor() {
    super('invalid cursor');
    this.name = 'InvalidCursorError';
  }
}

export interface RequestStore {
  save(record: RequestRecord): Promise<void>;
  /** Cursor paging, unlike offsets, does not repeat or miss rows while new ones arrive. */
  list(options: ListOptions): Promise<ListResult>;
  stats(options: StatsOptions): Promise<Stats>;
  /** Resolves to the number of deleted records. */
  deleteAll(): Promise<number>;
  /** Rejects when the store cannot be reached. */
  ping(): Promise<void>;
}

const LIST_ALL_PAGE_SIZE = 100;

/** Loads every matching record into memory. Meant for exports, not for request handling. */
export async function listAll(store: RequestStore, source?: Source): Promise<StoredRequest[]> {
  const all: StoredRequest[] = [];
  let before: string | undefined;
  do {
    const page = await store.list({ limit: LIST_ALL_PAGE_SIZE, before, source });
    all.push(...page.items);
    before = page.nextCursor ?? undefined;
  } while (before !== undefined);
  return all;
}

/** Nearest-rank percentile: always a value that was really observed, never an interpolation. */
export function percentile(values: readonly number[], p: number): number | null {
  const sorted = values.toSorted((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] ?? null;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);
const average = (values: readonly number[]) => ratio(sum(values), values.length);

/** For tests and local runs without a database. Nothing survives a restart. */
export class InMemoryRequestStore implements RequestStore {
  /** Oldest first. */
  #records: StoredRequest[] = [];
  #lastId = 0;

  async save(record: RequestRecord): Promise<void> {
    this.#lastId += 1;
    // Zero-padded so that string order matches insertion order.
    const id = String(this.#lastId).padStart(12, '0');
    // Copied, as a database would, so callers cannot change stored data by accident.
    this.#records.push({ ...structuredClone(record), id });
  }

  async list({ limit, before, source }: ListOptions): Promise<ListResult> {
    if (before !== undefined && !/^\d{12}$/.test(before)) throw new InvalidCursorError();

    const matches = this.#records
      .filter((record) => before === undefined || record.id < before)
      .filter((record) => source === undefined || record.source === source)
      .reverse();
    const items = structuredClone(matches.slice(0, limit));
    return { items, nextCursor: matches.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async stats({ since, bucketMinutes, source }: StatsOptions): Promise<Stats> {
    const records = this.#records.filter(
      (record) => record.createdAt >= since && (source === undefined || record.source === source),
    );
    const latencies = records.map((record) => record.latencyMs);
    const failed = countFailed(records);

    return {
      since,
      totals: {
        requests: records.length,
        failed,
        errorRate: ratio(failed, records.length),
        failovers: records.filter((record) => record.attemptCount > 1).length,
        avgLatencyMs: average(latencies),
        p95LatencyMs: percentile(latencies, 95),
        // Unknown values add nothing, so these totals are lower bounds.
        inputTokens: sum(records.map((record) => record.inputTokens ?? 0)),
        outputTokens: sum(records.map((record) => record.outputTokens ?? 0)),
        // totalTokens is null as soon as either side is unknown.
        requestsWithUnknownTokens: countUnknownTokens(records),
        costUsd: sum(records.map((record) => record.costUsd ?? 0)),
        requestsWithUnknownCost: records.filter((record) => record.costUsd === null).length,
      },
      providers: providerStats(records.flatMap((record) => record.attempts)),
      timeline: timeline(records, bucketMinutes * 60_000),
    };
  }

  async deleteAll(): Promise<number> {
    const count = this.#records.length;
    this.#records = [];
    return count;
  }

  async ping(): Promise<void> {}
}

function countFailed(records: readonly RequestRecord[]): number {
  return records.filter((record) => record.status === 'failed').length;
}

function countUnknownTokens(records: readonly RequestRecord[]): number {
  return records.filter((record) => record.totalTokens === null).length;
}

function providerStats(attempts: readonly Attempt[]): ProviderStats[] {
  return [...Map.groupBy(attempts, (attempt) => attempt.provider)]
    .map(([provider, all]) => {
      // A skipped attempt never reached the provider, and its 0 ms would flatter the average.
      const called = all.filter((attempt) => attempt.status !== 'skipped');
      const errors = called.filter((attempt) => attempt.status === 'error').length;
      const latencies = called.map((attempt) => attempt.latencyMs);
      return {
        provider,
        attempts: called.length,
        errors,
        skipped: all.length - called.length,
        errorRate: ratio(errors, called.length),
        avgLatencyMs: average(latencies),
        p95LatencyMs: percentile(latencies, 95),
      };
    })
    .sort((a, b) => (a.provider < b.provider ? -1 : 1));
}

/** Buckets without requests are left out rather than filled with zeros. */
function timeline(records: readonly RequestRecord[], bucketMs: number): TimelinePoint[] {
  const bucketOf = (record: RequestRecord) => Math.floor(record.createdAt.getTime() / bucketMs) * bucketMs;
  return [...Map.groupBy(records, bucketOf)]
    .sort(([a], [b]) => a - b)
    .map(([bucketStart, bucket]) => ({
      bucketStart: new Date(bucketStart),
      requests: bucket.length,
      failed: countFailed(bucket),
      avgLatencyMs: average(bucket.map((record) => record.latencyMs)),
      totalTokens: sum(bucket.map((record) => record.totalTokens ?? 0)),
      requestsWithUnknownTokens: countUnknownTokens(bucket),
    }));
}
