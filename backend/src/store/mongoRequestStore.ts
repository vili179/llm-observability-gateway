import { ObjectId } from 'mongodb';
import type { Collection, Db, Document, Filter } from 'mongodb';
import type { ProviderStats, RequestRecord, Stats, TimelinePoint } from '../types.ts';
import { InvalidCursorError } from './requestStore.ts';
import type { ListOptions, ListResult, RequestStore, StatsOptions } from './requestStore.ts';

type TotalsRow = Omit<Stats['totals'], 'errorRate' | 'p95LatencyMs'> & { p95: PercentileResult };
type ProviderRow = Omit<ProviderStats, 'errorRate' | 'p95LatencyMs'> & { p95: PercentileResult };

/** $percentile returns one entry per requested percentile, or null without numeric input. */
type PercentileResult = (number | null)[] | null;

const EMPTY_TOTALS: TotalsRow = {
  requests: 0,
  failed: 0,
  failovers: 0,
  avgLatencyMs: null,
  p95: null,
  inputTokens: 0,
  outputTokens: 0,
  requestsWithUnknownTokens: 0,
  costUsd: 0,
  requestsWithUnknownCost: 0,
};

const countIf = (condition: Document) => ({ $sum: { $cond: [condition, 1, 0] } });
// Approximate is the only method MongoDB offers here. It avoids sorting every latency in memory.
const p95 = (input: unknown) => ({ $percentile: { input, p: [0.95], method: 'approximate' } });
const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);

export class MongoRequestStore implements RequestStore {
  readonly #db: Db;
  readonly #requests: Collection<RequestRecord>;

  /** Takes a Db so the whole process shares one MongoClient, and with it one connection pool. */
  constructor(db: Db) {
    this.#db = db;
    this.#requests = db.collection<RequestRecord>('requests');
  }

  /** Safe to call on every start: creating an index that already exists does nothing. */
  async ensureIndexes(): Promise<void> {
    await this.#requests.createIndexes([
      { key: { createdAt: -1 } },
      // Equality field first, then the range field, so a source filter reads only matching entries.
      { key: { source: 1, createdAt: -1 } },
    ]);
  }

  async save(record: RequestRecord): Promise<void> {
    // Copied because insertOne adds _id to the object it is given.
    await this.#requests.insertOne({ ...record });
  }

  /**
   * Pages by _id, which is unique, so records created in the same millisecond cannot be lost.
   * ObjectIds follow insertion order within one process, but only to the second across processes.
   */
  async list({ limit, before, source }: ListOptions): Promise<ListResult> {
    const filter: Filter<RequestRecord> = {};
    if (source !== undefined) filter.source = source;
    if (before !== undefined) {
      if (!/^[0-9a-f]{24}$/.test(before)) throw new InvalidCursorError();
      filter._id = { $lt: new ObjectId(before) };
    }

    // One extra row tells us whether another page exists without a second query.
    const rows = await this.#requests.find(filter).sort({ _id: -1 }).limit(limit + 1).toArray();
    const items = rows.slice(0, limit).map(({ _id, ...record }) => ({ ...record, id: _id.toHexString() }));
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async stats({ since, bucketMinutes, source }: StatsOptions): Promise<Stats> {
    const $match = { createdAt: { $gte: since }, ...(source !== undefined && { source }) };
    // Not one snapshot: a request saved in between can appear in one result and not another.
    const [totals, providers, timeline] = await Promise.all([
      this.#totals($match),
      this.#providers($match),
      this.#timeline($match, bucketMinutes),
    ]);
    return { since, totals, providers, timeline };
  }

  async deleteAll(): Promise<number> {
    const { deletedCount } = await this.#requests.deleteMany({});
    return deletedCount;
  }

  async ping(): Promise<void> {
    await this.#db.command({ ping: 1 });
  }

  async #totals($match: Document): Promise<Stats['totals']> {
    const [row = EMPTY_TOTALS] = await this.#requests
      .aggregate<TotalsRow>([
        { $match },
        {
          $group: {
            _id: null,
            requests: { $sum: 1 },
            failed: countIf({ $eq: ['$status', 'failed'] }),
            failovers: countIf({ $gt: ['$attemptCount', 1] }),
            avgLatencyMs: { $avg: '$latencyMs' },
            p95: p95('$latencyMs'),
            // $sum ignores null, so unknown values add nothing.
            inputTokens: { $sum: '$inputTokens' },
            outputTokens: { $sum: '$outputTokens' },
            // totalTokens is null as soon as either side is unknown.
            requestsWithUnknownTokens: countIf({ $eq: ['$totalTokens', null] }),
            costUsd: { $sum: '$costUsd' },
            requestsWithUnknownCost: countIf({ $eq: ['$costUsd', null] }),
          },
        },
        { $project: { _id: 0 } },
      ])
      .toArray();

    const { p95: percentiles, ...totals } = row;
    return {
      ...totals,
      errorRate: ratio(totals.failed, totals.requests),
      p95LatencyMs: percentiles?.[0] ?? null,
    };
  }

  async #providers($match: Document): Promise<ProviderStats[]> {
    const isSkipped = { $eq: ['$attempts.status', 'skipped'] };
    // $avg and $percentile ignore null, which keeps the 0 ms of skipped attempts out.
    const latencyMs = { $cond: [isSkipped, null, '$attempts.latencyMs'] };

    const rows = await this.#requests
      .aggregate<ProviderRow>([
        { $match },
        // Drops prompts and responses before $unwind copies the document once per attempt.
        { $project: { 'attempts.provider': 1, 'attempts.status': 1, 'attempts.latencyMs': 1 } },
        { $unwind: '$attempts' },
        {
          $group: {
            _id: '$attempts.provider',
            attempts: countIf({ $not: isSkipped }),
            errors: countIf({ $eq: ['$attempts.status', 'error'] }),
            skipped: countIf(isSkipped),
            avgLatencyMs: { $avg: latencyMs },
            p95: p95(latencyMs),
          },
        },
        { $sort: { _id: 1 } },
        { $addFields: { provider: '$_id' } },
        { $project: { _id: 0 } },
      ])
      .toArray();

    return rows.map(({ p95: percentiles, ...stats }) => ({
      ...stats,
      errorRate: ratio(stats.errors, stats.attempts),
      p95LatencyMs: percentiles?.[0] ?? null,
    }));
  }

  async #timeline($match: Document, bucketMinutes: number): Promise<TimelinePoint[]> {
    return this.#requests
      .aggregate<TimelinePoint>([
        { $match },
        {
          $group: {
            _id: { $dateTrunc: { date: '$createdAt', unit: 'minute', binSize: bucketMinutes } },
            requests: { $sum: 1 },
            failed: countIf({ $eq: ['$status', 'failed'] }),
            avgLatencyMs: { $avg: '$latencyMs' },
            totalTokens: { $sum: '$totalTokens' },
            requestsWithUnknownTokens: countIf({ $eq: ['$totalTokens', null] }),
          },
        },
        { $sort: { _id: 1 } },
        { $addFields: { bucketStart: '$_id' } },
        { $project: { _id: 0 } },
      ])
      .toArray();
  }
}
