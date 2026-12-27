import { randomUUID } from 'node:crypto';
import { countsAgainstBreaker, toProviderError } from '../errors.ts';
import type { RequestStore } from '../store/requestStore.ts';
import type { Attempt, Provider, RequestRecord, Source } from '../types.ts';
import type { BreakerSnapshot, CircuitBreaker } from './circuitBreaker.ts';
import { costUsd, priceKey } from './pricing.ts';
import type { PriceTable } from './pricing.ts';
import type { QueueStats, RequestQueue } from './requestQueue.ts';

/** A write normally takes milliseconds. A frozen database would otherwise hold every answer back. */
const STORE_TIMEOUT_MS = 2_000;

export interface LlmServiceDeps {
  /** In failover order: the first healthy provider answers. */
  providers: Provider[];
  queue: RequestQueue;
  store: RequestStore;
  prices: PriceTable;
  /** Called once per provider. The breaker must not reject: it decides itself what to do without its storage. */
  createBreaker: (provider: Provider) => CircuitBreaker;
  /** Applies to each provider separately, so the worst case is this times the provider count. */
  attemptTimeoutMs: number;
  maxOutputTokens: number;
  /** Sees every finished request, stored or not. Must return at once: the caller is waiting. */
  onRecord?: ((record: RequestRecord) => void) | undefined;
  /** Wall clock, for timestamps only. */
  now?: () => number;
  logError?: (message: string, err: unknown) => void;
}

export interface GenerateInput {
  prompt: string;
  priority?: number | undefined;
  /** Restricts the call to these providers. Failover order still comes from the configuration. */
  providers?: string[] | undefined;
  source?: Source | undefined;
  runId?: string | undefined;
  promptId?: string | undefined;
}

export interface GenerateOutput {
  record: RequestRecord;
  /** False when the store did not confirm the record in time. A slow write can still arrive later. */
  persisted: boolean;
}

export interface ProviderState {
  name: string;
  model: string;
  breaker: BreakerSnapshot;
}

/** The caller named a provider that is not configured. */
export class UnknownProviderError extends Error {
  constructor(names: string[]) {
    super(`unknown providers: ${names.join(', ')}`);
    this.name = 'UnknownProviderError';
  }
}

/** Durations use a monotonic clock: the wall clock can be set back during a call. */
function stopwatch(): () => number {
  const startedAt = performance.now();
  return () => Math.round(performance.now() - startedAt);
}

interface Route {
  provider: Provider;
  breaker: CircuitBreaker;
}

interface AttemptOutcome {
  attempt: Attempt;
  /** Null unless the attempt succeeded. */
  text: string | null;
}

/** Runs a prompt through the queue, then through the providers in order until one answers. */
export class LlmService {
  readonly #deps: LlmServiceDeps;
  readonly #routes: Route[];
  readonly #now: () => number;
  readonly #logError: (message: string, err: unknown) => void;

  constructor(deps: LlmServiceDeps) {
    this.#deps = deps;
    this.#logError = deps.logError ?? ((message, err) => console.error(message, err));
    this.#now = deps.now ?? (() => Date.now());
    this.#routes = deps.providers.map((provider) => ({
      provider,
      breaker: deps.createBreaker(provider),
    }));
  }

  /**
   * Resolves even when every provider fails: that is a recorded outcome, not an exception.
   * Rejects only when the request never ran: unknown provider, or a full or stopped queue.
   */
  async generate(input: GenerateInput): Promise<GenerateOutput> {
    const routes = this.#selectRoutes(input.providers);
    const createdAt = new Date(this.#now());

    const record = await this.#deps.queue.enqueue(
      (queueWaitMs) => this.#run(input, routes, createdAt, queueWaitMs),
      input.priority,
    );
    this.#notify(record);
    // Outside the queue slot, so a slow store does not hold back provider calls.
    return { record, persisted: await this.#persist(record) };
  }

  providerStates(): Promise<ProviderState[]> {
    return Promise.all(
      this.#routes.map(async ({ provider, breaker }) => ({
        name: provider.name,
        model: provider.model,
        breaker: await breaker.snapshot(),
      })),
    );
  }

  queueStats(): QueueStats {
    return this.#deps.queue.stats();
  }

  #selectRoutes(names: string[] | undefined): Route[] {
    if (!names) return this.#routes;
    const unknown = names.filter((name) => !this.#routes.some((route) => route.provider.name === name));
    // Dropping a misspelled name would let a benchmark quietly measure fewer providers.
    if (unknown.length > 0) throw new UnknownProviderError(unknown);
    return this.#routes.filter((route) => names.includes(route.provider.name));
  }

  #notify(record: RequestRecord): void {
    try {
      this.#deps.onRecord?.(record);
    } catch (err) {
      this.#logError(`failed to observe request ${record.requestId}`, err);
    }
  }

  /** Observability must not break the product: a store outage costs a record, not the answer. */
  async #persist(record: RequestRecord): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      const giveUp = () => reject(new Error(`the store did not answer within ${STORE_TIMEOUT_MS} ms`));
      timer = setTimeout(giveUp, STORE_TIMEOUT_MS);
    });
    try {
      // race() also handles a save that rejects after the timeout, so it cannot end the process.
      await Promise.race([this.#deps.store.save(record), timeout]);
      return true;
    } catch (err) {
      this.#logError(`failed to persist request ${record.requestId}`, err);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async #run(
    input: GenerateInput,
    routes: Route[],
    createdAt: Date,
    queueWaitMs: number,
  ): Promise<RequestRecord> {
    const elapsedMs = stopwatch();
    const attempts: Attempt[] = [];
    let response: string | null = null;

    for (const route of routes) {
      const { attempt, text } = await this.#attempt(route, input.prompt);
      attempts.push(attempt);
      if (text !== null) {
        response = text;
        break;
      }
    }

    const winner = attempts.find((attempt) => attempt.status === 'success');
    const inputTokens = winner?.inputTokens ?? null;
    const outputTokens = winner?.outputTokens ?? null;

    return {
      requestId: randomUUID(),
      createdAt,
      source: input.source ?? 'api',
      status: winner ? 'success' : 'failed',
      prompt: input.prompt,
      response,
      finalProvider: winner?.provider ?? null,
      finalModel: winner?.model ?? null,
      queueWaitMs,
      latencyMs: elapsedMs(),
      attemptCount: attempts.length,
      attempts,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens === null || outputTokens === null ? null : inputTokens + outputTokens,
      costUsd: winner?.costUsd ?? null,
      runId: input.runId ?? null,
      promptId: input.promptId ?? null,
      requestedProviders: input.providers ?? null,
    };
  }

  /** Never throws. Settles the breaker exactly once for every request the breaker allowed. */
  async #attempt({ provider, breaker }: Route, prompt: string): Promise<AttemptOutcome> {
    const permit = await breaker.acquire();
    // From here on, so the latency is the provider's alone and not that of a shared breaker.
    const elapsedMs = stopwatch();
    const base = {
      provider: provider.name,
      model: provider.model,
      startedAt: new Date(this.#now()),
      inputTokens: null,
      outputTokens: null,
      costUsd: null,
      finishReason: null,
    };

    if (permit === null) {
      return {
        attempt: {
          ...base,
          status: 'skipped',
          errorType: 'breaker_open',
          httpStatus: null,
          errorMessage: 'circuit breaker is open',
          latencyMs: 0,
        },
        text: null,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#deps.attemptTimeoutMs);
    try {
      const { text, usage, finishReason } = await provider.generate(prompt, {
        signal: controller.signal,
        maxOutputTokens: this.#deps.maxOutputTokens,
      });
      const latencyMs = elapsedMs();
      await breaker.recordSuccess(permit);
      return {
        attempt: {
          ...base,
          status: 'success',
          errorType: null,
          httpStatus: 200,
          errorMessage: null,
          latencyMs,
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
          costUsd: costUsd(usage, this.#deps.prices[priceKey(provider.name, provider.model)]),
          finishReason,
        },
        text,
      };
    } catch (err) {
      const latencyMs = elapsedMs();
      const error = toProviderError(err, controller.signal);
      if (countsAgainstBreaker(error)) await breaker.recordFailure(permit);
      else await breaker.release(permit);
      return {
        attempt: {
          ...base,
          status: 'error',
          errorType: error.type,
          httpStatus: error.httpStatus,
          errorMessage: error.message,
          latencyMs,
        },
        text: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
