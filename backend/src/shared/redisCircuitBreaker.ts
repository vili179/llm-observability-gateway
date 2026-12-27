import { InMemoryCircuitBreaker } from '../core/circuitBreaker.ts';
import type { BreakerSnapshot, BreakerState, CircuitBreaker, CircuitBreakerOptions, Permit } from '../core/circuitBreaker.ts';
import type { RedisClient } from './redisClient.ts';
import type { SharedState } from './sharedState.ts';

/** Removes the state of providers that are no longer configured. */
const IDLE_TTL_MS = 24 * 60 * 60_000;

export interface RedisCircuitBreakerOptions extends CircuitBreakerOptions {
  client: RedisClient;
  /** Breakers with the same key share one state. */
  key: string;
  /**
   * After this time, a trial without a result is given up and another call may take its place.
   * Without it, an instance that dies during its trial would keep the provider blocked forever.
   * Must be longer than the longest call.
   */
  trialLeaseMs: number;
}

/** One breaker for all instances. Rejects when Redis does not answer: see FallbackCircuitBreaker. */
export class RedisCircuitBreaker implements CircuitBreaker {
  readonly #options: RedisCircuitBreakerOptions;
  readonly #ttlMs: number;

  constructor(options: RedisCircuitBreakerOptions) {
    this.#options = options;
    this.#ttlMs = options.cooldownMs + options.trialLeaseMs + IDLE_TTL_MS;
  }

  async acquire(): Promise<Permit | null> {
    const { client, key, cooldownMs, trialLeaseMs } = this.#options;
    const generation = await client.acquirePermit(key, this.#now(), cooldownMs, trialLeaseMs, this.#ttlMs);
    return generation === null ? null : { issuer: this, generation };
  }

  recordSuccess(permit: Permit): Promise<void> {
    return this.#settle('success', permit);
  }

  recordFailure(permit: Permit): Promise<void> {
    return this.#settle('failure', permit);
  }

  release(permit: Permit): Promise<void> {
    return this.#settle('release', permit);
  }

  async snapshot(): Promise<BreakerSnapshot> {
    const { client, key } = this.#options;
    const reply = await client.readBreaker(key, this.#now());
    // The client's types lose the order of the elements in a script's reply.
    const [state, consecutiveFailures, retryInMs] = reply as [BreakerState, number, number];
    return { state, consecutiveFailures, retryInMs: state === 'open' ? retryInMs : null };
  }

  async #settle(outcome: 'success' | 'failure' | 'release', { generation }: Permit): Promise<void> {
    const { client, key, failureThreshold, cooldownMs } = this.#options;
    await client.settlePermit(key, this.#now(), outcome, generation, failureThreshold, cooldownMs, this.#ttlMs);
  }

  /** Undefined makes the scripts use the clock of Redis. */
  #now(): number | undefined {
    return this.#options.now?.();
  }
}

/**
 * Uses the shared breaker, and one of its own while Redis is away. Never rejects.
 *
 * The own breaker starts without knowledge of the shared one, so an instance may have to discover
 * a running outage again. The alternatives are worse: without any breaker, every request would wait
 * for a dead provider, and refusing calls would turn a Redis outage into a gateway outage.
 */
export class FallbackCircuitBreaker implements CircuitBreaker {
  readonly #sharedState: SharedState;
  readonly #shared: CircuitBreaker;
  readonly #own: CircuitBreaker;

  constructor(sharedState: SharedState, shared: CircuitBreaker, options: CircuitBreakerOptions) {
    this.#sharedState = sharedState;
    this.#shared = shared;
    this.#own = new InMemoryCircuitBreaker(options);
  }

  acquire(): Promise<Permit | null> {
    return this.#sharedState.run(
      () => this.#shared.acquire(),
      () => this.#own.acquire(),
    );
  }

  recordSuccess(permit: Permit): Promise<void> {
    return this.#settle(permit, () => permit.issuer.recordSuccess(permit));
  }

  recordFailure(permit: Permit): Promise<void> {
    return this.#settle(permit, () => permit.issuer.recordFailure(permit));
  }

  release(permit: Permit): Promise<void> {
    return this.#settle(permit, () => permit.issuer.release(permit));
  }

  snapshot(): Promise<BreakerSnapshot> {
    return this.#sharedState.run(
      () => this.#shared.snapshot(),
      () => this.#own.snapshot(),
    );
  }

  /**
   * The breaker that allowed the call gets its result, also when Redis went away or came back in the
   * meantime. A result that Redis misses is lost: it is one failure less, or a trial that expires.
   */
  async #settle(permit: Permit, settle: () => Promise<void>): Promise<void> {
    if (permit.issuer === this.#shared) await this.#sharedState.run(settle, () => {});
    else await settle();
  }
}
