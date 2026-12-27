export type BreakerState = 'closed' | 'open' | 'half_open';

export interface CircuitBreakerOptions {
  /** Consecutive failures that open the breaker. */
  failureThreshold: number;
  cooldownMs: number;
  now?: () => number;
}

export interface BreakerSnapshot {
  state: BreakerState;
  consecutiveFailures: number;
  /** Epoch ms from which a trial is allowed. Null unless the breaker is open. */
  retryAt: number | null;
}

/**
 * Stops calling a provider that keeps failing, then probes it with one request at a time.
 *
 * Every allowRequest() that returns true must be followed by exactly one of recordSuccess(),
 * recordFailure() or release(). Otherwise a half-open breaker keeps its only trial slot forever.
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

  constructor(options: CircuitBreakerOptions) {
    this.#failureThreshold = options.failureThreshold;
    this.#cooldownMs = options.cooldownMs;
    this.#now = options.now ?? Date.now;
  }

  /** Not a pure query: it moves open to half_open and claims the trial slot. */
  allowRequest(): boolean {
    if (this.#state === 'closed') return true;

    if (this.#state === 'open') {
      if (this.#now() < this.#retryAt) return false;
      // Moving lazily, on the next request, avoids a timer per provider.
      this.#state = 'half_open';
    }

    // One trial only: a burst could knock over a provider that is just recovering.
    if (this.#trialInFlight) return false;
    this.#trialInFlight = true;
    return true;
  }

  recordSuccess(): void {
    // A late answer to a call that started before the breaker opened. Only a trial may close it.
    if (this.#state === 'open') return;
    this.#state = 'closed';
    this.#consecutiveFailures = 0;
    this.#trialInFlight = false;
  }

  recordFailure(): void {
    // Late failures must not keep extending the cool-down.
    if (this.#state === 'open') return;
    this.#consecutiveFailures += 1;
    if (this.#state === 'half_open' || this.#consecutiveFailures >= this.#failureThreshold) {
      this.#state = 'open';
      this.#retryAt = this.#now() + this.#cooldownMs;
      this.#trialInFlight = false;
    }
  }

  /** For attempts that say nothing about provider health, e.g. a rejected prompt. */
  release(): void {
    this.#trialInFlight = false;
  }

  snapshot(): BreakerSnapshot {
    return {
      state: this.#state,
      consecutiveFailures: this.#consecutiveFailures,
      retryAt: this.#state === 'open' ? this.#retryAt : null,
    };
  }
}
