/** How often a broken Redis is tried again. */
const RETRY_INTERVAL_MS = 1_000;

export interface SharedStateOptions {
  log: (message: string, err?: unknown) => void;
  now?: () => number;
}

/**
 * Decides, call by call, between Redis and the fallback inside this process.
 *
 * After a failure, one call per interval tries Redis again and the others skip it. Otherwise every
 * request would wait for the timeout of a frozen Redis, several times each.
 */
export class SharedState {
  readonly #log: SharedStateOptions['log'];
  readonly #now: () => number;
  #available = true;
  #retryAt = 0;

  constructor(options: SharedStateOptions) {
    this.#log = options.log;
    this.#now = options.now ?? (() => performance.now());
  }

  /** False while this instance works alone. */
  get available(): boolean {
    return this.#available;
  }

  async run<T>(shared: () => Promise<T>, fallback: () => T | Promise<T>): Promise<T> {
    if (!this.#available) {
      if (this.#now() < this.#retryAt) return fallback();
      this.#retryAt = this.#now() + RETRY_INTERVAL_MS;
    }
    let result: T;
    try {
      result = await shared();
    } catch (err) {
      this.#retryAt = this.#now() + RETRY_INTERVAL_MS;
      if (this.#available) this.#log('Redis is unavailable, continuing with state of this instance only', err);
      this.#available = false;
      return fallback();
    }
    if (!this.#available) this.#log('Redis is available again');
    this.#available = true;
    return result;
  }
}
