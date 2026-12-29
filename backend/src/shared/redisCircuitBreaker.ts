import { InMemoryCircuitBreaker } from '../core/circuitBreaker.ts';
import type { BreakerSnapshot, BreakerState, CircuitBreaker, CircuitBreakerOptions, Permit } from '../core/circuitBreaker.ts';
import type { RedisClient } from './redisClient.ts';
import type { SharedState } from './sharedState.ts';

/** Removes the state of providers that are no longer configured. */
const IDLE_TTL_MS = 24 * 60 * 60_000;

export interface RedisCircuitBreakerOptions extends CircuitBreakerOptions {
  client: RedisClient;
  key: string;
  /**
   * After this time another call may take over the trial. Otherwise an instance that dies during
   * its trial would block the provider forever. Must be longer than the longest call.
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
 * The own breaker knows nothing about the shared one, so an instance may have to discover a running
 * outage again.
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
   * The result goes to the breaker that allowed the call, even if Redis went away or came back in
   * the meantime. A result that Redis misses is lost.
   */
  async #settle(permit: Permit, settle: () => Promise<void>): Promise<void> {
    if (permit.issuer === this.#shared) await this.#sharedState.run(settle, () => {});
    else await settle();
  }
}
