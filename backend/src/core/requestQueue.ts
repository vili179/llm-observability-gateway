export class QueueFullError extends Error {
  constructor() {
    super('request queue is full');
    this.name = 'QueueFullError';
  }
}

export class QueueStoppedError extends Error {
  constructor() {
    super('request queue is stopped');
    this.name = 'QueueStoppedError';
  }
}

export interface RequestQueueOptions {
  maxConcurrent: number;
  /** Most task starts allowed in any windowMs span. */
  maxPerWindow: number;
  windowMs: number;
  /** Most tasks allowed to wait. Tasks that can start at once do not count. */
  maxQueued: number;
  now?: () => number;
}

export interface QueueStats {
  active: number;
  queued: number;
  startsInWindow: number;
  /**
   * Refused because the queue was full, since the process started. Only counted: storing a record
   * for each one would add database writes at the moment the gateway is overloaded.
   */
  rejected: number;
}

interface QueueEntry {
  priority: number;
  enqueuedAt: number;
  run: (queuedMs: number) => Promise<void>;
  reject: (reason: Error) => void;
}

/**
 * In-memory priority queue with a concurrency limit and a sliding-window rate limit.
 *
 * A sliding window, unlike a fixed one, cannot let through two full bursts around a window
 * boundary. The cost is one stored timestamp per start, at most maxPerWindow of them.
 *
 * Waiting tasks are lost if the process dies, and strict priority can starve low priorities.
 */
export class RequestQueue {
  readonly #maxConcurrent: number;
  readonly #maxPerWindow: number;
  readonly #windowMs: number;
  readonly #maxQueued: number;
  readonly #now: () => number;

  /** Sorted by priority, highest first, then by arrival. */
  readonly #waiting: QueueEntry[] = [];
  /** Start times still inside the window, oldest first. */
  readonly #starts: number[] = [];
  #active = 0;
  #rejected = 0;
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;

  constructor(options: RequestQueueOptions) {
    this.#maxConcurrent = options.maxConcurrent;
    this.#maxPerWindow = options.maxPerWindow;
    this.#windowMs = options.windowMs;
    this.#maxQueued = options.maxQueued;
    // Monotonic: a wall clock set back by NTP would stall the window.
    this.#now = options.now ?? (() => performance.now());
  }

  /** Runs the task when the limits allow and settles with its result. Higher priority goes first. */
  enqueue<T>(task: (queuedMs: number) => Promise<T>, priority = 0): Promise<T> {
    if (this.#stopped) return Promise.reject(new QueueStoppedError());

    // Capacity may have freed up before the timer fired. Earlier tasks get it first.
    this.#drain();
    if (!this.#hasCapacity() && this.#waiting.length >= this.#maxQueued) {
      this.#rejected += 1;
      return Promise.reject(new QueueFullError());
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueueEntry = {
        priority,
        enqueuedAt: this.#now(),
        run: async (queuedMs) => {
          try {
            resolve(await task(queuedMs));
          } catch (err) {
            reject(err);
          }
        },
        reject,
      };
      const index = this.#waiting.findIndex((other) => other.priority < priority);
      this.#waiting.splice(index === -1 ? this.#waiting.length : index, 0, entry);
      this.#drain();
    });
  }

  /** Rejects waiting tasks and refuses new ones. Running tasks are left to finish. */
  stop(): void {
    this.#stopped = true;
    this.#clearTimer();
    for (const entry of this.#waiting.splice(0)) {
      entry.reject(new QueueStoppedError());
    }
  }

  stats(): QueueStats {
    this.#dropExpiredStarts();
    return {
      active: this.#active,
      queued: this.#waiting.length,
      startsInWindow: this.#starts.length,
      rejected: this.#rejected,
    };
  }

  /** The only place tasks start. Called whenever a task arrives, a task ends or the window moves. */
  #drain(): void {
    this.#clearTimer();
    while (this.#hasCapacity()) {
      const entry = this.#waiting.shift();
      if (!entry) return;
      void this.#start(entry);
    }
    this.#scheduleWakeUp();
  }

  async #start(entry: QueueEntry): Promise<void> {
    const startedAt = this.#now();
    // Counted before the task runs, so a task that enqueues more work sees correct limits.
    this.#active += 1;
    this.#starts.push(startedAt);
    await entry.run(Math.round(startedAt - entry.enqueuedAt));
    this.#active -= 1;
    this.#drain();
  }

  #hasCapacity(): boolean {
    this.#dropExpiredStarts();
    return this.#active < this.#maxConcurrent && this.#starts.length < this.#maxPerWindow;
  }

  #dropExpiredStarts(): void {
    const cutoff = this.#now() - this.#windowMs;
    while (this.#starts[0] !== undefined && this.#starts[0] <= cutoff) {
      this.#starts.shift();
    }
  }

  #scheduleWakeUp(): void {
    // At the concurrency limit, the next task to finish drains the queue, so no timer is needed.
    if (this.#waiting.length === 0 || this.#active >= this.#maxConcurrent) return;
    const oldest = this.#starts[0];
    if (oldest === undefined) return;

    const delayMs = Math.ceil(oldest + this.#windowMs - this.#now());
    // Deliberately not unref'd: the process could otherwise exit with callers still waiting.
    this.#timer = setTimeout(() => this.#drain(), delayMs);
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    clearTimeout(this.#timer);
    this.#timer = null;
  }
}
