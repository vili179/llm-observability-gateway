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

/** Says which period between two outages a call belongs to. Opaque to callers. */
export type Permit = number & { readonly __brand: 'Permit' };

/**
 * Stops calling a provider that keeps failing, then probes it with one request at a time.
 *
 * Every permit from acquire() must be handed back by exactly one of recordSuccess(),
 * recordFailure() or release(). Otherwise a half-open breaker keeps its only trial slot forever.
 *
 * A permit expires when the breaker opens. A slow call from before the outage can finish during a
 * later trial, and its result must not be taken for the result of that trial.
 *
 * State is per process: with several instances, each one learns about an outage by itself.
 */
export class CircuitBreaker {
  readonly #failureThreshold: number;
  readonly #cooldownMs: number;
  readonly #now: () => number;

  #state: BreakerState = 'closed';
  #consecutiveFailures = 0;
  #retryAt = 0;
  #trialInFlight = false;
  /** Goes up each time the breaker opens, which makes every earlier permit stale. */
  #generation = 0;

  constructor(options: CircuitBreakerOptions) {
    this.#failureThreshold = options.failureThreshold;
    this.#cooldownMs = options.cooldownMs;
    this.#now = options.now ?? (() => performance.now());
  }

  /** Null means: do not call the provider. Can move open to half_open and claim the trial slot. */
  acquire(): Permit | null {
    if (this.#state === 'closed') return this.#generation as Permit;

    if (this.#state === 'open') {
      if (this.#now() < this.#retryAt) return null;
      // Moving lazily, on the next request, avoids a timer per provider.
      this.#state = 'half_open';
    }

    // One trial only: a burst could knock over a provider that is just recovering.
    if (this.#trialInFlight) return null;
    this.#trialInFlight = true;
    return this.#generation as Permit;
  }

  recordSuccess(permit: Permit): void {
    if (permit !== this.#generation) return;
    this.#state = 'closed';
    this.#consecutiveFailures = 0;
    this.#trialInFlight = false;
  }

  recordFailure(permit: Permit): void {
    if (permit !== this.#generation) return;
    this.#consecutiveFailures += 1;
    if (this.#state === 'half_open' || this.#consecutiveFailures >= this.#failureThreshold) {
      this.#state = 'open';
      this.#generation += 1;
      this.#retryAt = this.#now() + this.#cooldownMs;
      this.#trialInFlight = false;
    }
  }

  /** For attempts that say nothing about provider health, e.g. a rejected prompt. */
  release(permit: Permit): void {
    if (permit !== this.#generation) return;
    this.#trialInFlight = false;
  }

  snapshot(): BreakerSnapshot {
    return {
      state: this.#state,
      consecutiveFailures: this.#consecutiveFailures,
      retryInMs: this.#state === 'open' ? Math.max(0, Math.ceil(this.#retryAt - this.#now())) : null,
    };
  }
}
