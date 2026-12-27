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

/** A limit on task starts that applies beyond this queue, e.g. to all instances together. */
export interface StartLimit {
  /** Records a start and resolves to 0, or resolves to the time in ms to wait before asking again. Must not reject. */
  reserve(): Promise<number>;
}

export interface RequestQueueOptions {
  maxConcurrent: number;
  /** Most task starts allowed in any windowMs span. */
  maxPerWindow: number;
  windowMs: number;
  /** Most tasks allowed to wait. Tasks that can start at once do not count. */
  maxQueued: number;
  /** Asked before each start, in addition to the limits above. */
  startLimit?: StartLimit | undefined;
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

interface Hold {
  timer: NodeJS.Timeout;
  end: () => void;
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
 * A task held back by the optional StartLimit keeps its place among the running tasks. A task with a
 * higher priority that arrives meanwhile cannot overtake it, which spares the queue a second,
 * asynchronous way to pick the next task.
 *
 * Waiting tasks are lost if the process dies, and strict priority can starve low priorities.
 */
export class RequestQueue {
  readonly #maxConcurrent: number;
  readonly #maxPerWindow: number;
  readonly #windowMs: number;
  readonly #maxQueued: number;
  readonly #startLimit: StartLimit | undefined;
  readonly #now: () => number;

  /** Sorted by priority, highest first, then by arrival. */
  readonly #waiting: QueueEntry[] = [];
  /** Start times still inside the window, oldest first. */
  readonly #starts: number[] = [];
  /** Tasks that hold a concurrency slot but wait for the StartLimit. */
  readonly #held = new Set<Hold>();
  #active = 0;
  #rejected = 0;
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;

  constructor(options: RequestQueueOptions) {
    this.#maxConcurrent = options.maxConcurrent;
    this.#maxPerWindow = options.maxPerWindow;
    this.#windowMs = options.windowMs;
    this.#maxQueued = options.maxQueued;
    this.#startLimit = options.startLimit;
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
    // They have not started, and their wait could outlast the shutdown deadline.
    for (const { timer, end } of this.#held) {
      clearTimeout(timer);
      end();
    }
  }

  stats(): QueueStats {
    this.#dropExpiredStarts();
    return {
      active: this.#active - this.#held.size,
      queued: this.#waiting.length + this.#held.size,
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
    // Counted before the task runs, so a task that enqueues more work sees correct limits.
    this.#active += 1;
    const reservedAt = this.#now();
    this.#starts.push(reservedAt);
    if (this.#startLimit) {
      await this.#awaitStartLimit(this.#startLimit);
      this.#moveStartToNow(reservedAt);
    }
    if (this.#stopped) entry.reject(new QueueStoppedError());
    else await entry.run(Math.round(this.#now() - entry.enqueuedAt));
    this.#active -= 1;
    this.#drain();
  }

  async #awaitStartLimit(limit: StartLimit): Promise<void> {
    while (!this.#stopped) {
      const waitMs = await limit.reserve();
      if (waitMs <= 0 || this.#stopped) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      const hold: Hold = { timer: setTimeout(resolve, waitMs), end: resolve };
      this.#held.add(hold);
      await promise;
      this.#held.delete(hold);
    }
  }

  /** After a long hold, the reserved start may have left the window before the task began. */
  #moveStartToNow(reservedAt: number): void {
    const index = this.#starts.indexOf(reservedAt);
    if (index !== -1) this.#starts.splice(index, 1);
    this.#starts.push(this.#now());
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
