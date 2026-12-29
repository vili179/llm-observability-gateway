export type BreakerState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  /** Consecutive failures that open the breaker. */
  failureThreshold: number;
  cooldownMs: number;
  /** Must be monotonic. A wall clock set back during an outage would extend the cool-down. */
  now?: () => number;
}

export interface BreakerSnapshot {
  state: BreakerState;
  consecutiveFailures: number;
  /** Time left until a trial is allowed. Null unless the breaker is open. */
  retryInMs: number | null;
}

/** Permission for one call. */
export interface Permit {
  readonly issuer: CircuitBreaker;
  readonly generation: string;
}

/**
 * Stops calling a provider that keeps failing, then probes it with one request at a time.
 *
 * Every permit from acquire() must be handed back by exactly one of recordSuccess(),
 * recordFailure() or release(). Otherwise a half-open breaker keeps its only trial slot forever.
 *
 * A permit expires when the breaker opens, so a slow call from before the outage cannot decide a
 * later trial.
 */
export interface CircuitBreaker {
  /** Null means: do not call the provider. Can move open to half_open and claim the trial slot. */
  acquire(): Promise<Permit | null>;
  recordSuccess(permit: Permit): Promise<void>;
  recordFailure(permit: Permit): Promise<void>;
  /** For attempts that say nothing about provider health, e.g. a rejected prompt. */
  release(permit: Permit): Promise<void>;
  snapshot(): Promise<BreakerSnapshot>;
}

export class InMemoryCircuitBreaker implements CircuitBreaker {
  readonly #failureThreshold: number;
  readonly #cooldownMs: number;
  readonly #now: () => number;

  #state: BreakerState = 'closed';
  #consecutiveFailures = 0;
  #retryAt = 0;
  #trialInFlight = false;
  /** Bumped each time the breaker opens, which makes every earlier permit stale. */
  #generation = 0;

  constructor(options: CircuitBreakerOptions) {
    this.#failureThreshold = options.failureThreshold;
    this.#cooldownMs = options.cooldownMs;
    this.#now = options.now ?? (() => performance.now());
  }

  async acquire(): Promise<Permit | null> {
    if (this.#state === 'closed') return this.#permit();

    if (this.#state === 'open') {
      if (this.#now() < this.#retryAt) return null;
      this.#state = 'half_open';
    }

    // One trial only: a burst could knock over a recovering provider.
    if (this.#trialInFlight) return null;
    this.#trialInFlight = true;
    return this.#permit();
  }

  async recordSuccess(permit: Permit): Promise<void> {
    if (!this.#isCurrent(permit)) return;
    this.#state = 'closed';
    this.#consecutiveFailures = 0;
    this.#trialInFlight = false;
  }

  async recordFailure(permit: Permit): Promise<void> {
    if (!this.#isCurrent(permit)) return;
    this.#consecutiveFailures += 1;
    if (this.#state === 'half_open' || this.#consecutiveFailures >= this.#failureThreshold) {
      this.#state = 'open';
      this.#generation += 1;
      this.#retryAt = this.#now() + this.#cooldownMs;
      this.#trialInFlight = false;
    }
  }

  async release(permit: Permit): Promise<void> {
    if (!this.#isCurrent(permit)) return;
    this.#trialInFlight = false;
  }

  async snapshot(): Promise<BreakerSnapshot> {
    return {
      state: this.#state,
      consecutiveFailures: this.#consecutiveFailures,
      retryInMs: this.#state === 'open' ? Math.max(0, Math.ceil(this.#retryAt - this.#now())) : null,
    };
  }

  #permit(): Permit {
    return { issuer: this, generation: String(this.#generation) };
  }

  #isCurrent(permit: Permit): boolean {
    return permit.generation === String(this.#generation);
  }
}
