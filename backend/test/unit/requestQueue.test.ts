import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueueFullError, QueueStoppedError, RequestQueue } from '../../src/core/requestQueue.ts';
import type { RequestQueueOptions } from '../../src/core/requestQueue.ts';

function createQueue(overrides: Partial<RequestQueueOptions> = {}) {
  return new RequestQueue({
    maxConcurrent: 10,
    maxPerWindow: 100,
    windowMs: 60_000,
    maxQueued: 100,
    ...overrides,
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('RequestQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never runs more than maxConcurrent tasks at once', async () => {
    const queue = createQueue({ maxConcurrent: 2 });
    let running = 0;
    let peak = 0;
    const task = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await sleep(100);
      running -= 1;
    };

    const all = Promise.all(Array.from({ length: 5 }, () => queue.enqueue(task)));
    expect(queue.stats()).toEqual({ active: 2, queued: 3, startsInWindow: 2, rejected: 0 });
    await vi.advanceTimersByTimeAsync(300);
    await all;

    expect(peak).toBe(2);
    expect(queue.stats()).toEqual({ active: 0, queued: 0, startsInWindow: 5, rejected: 0 });
  });

  it('runs higher priority first and keeps FIFO order within a priority', async () => {
    const queue = createQueue({ maxConcurrent: 1 });
    const order: string[] = [];
    const add = (label: string, priority?: number) =>
      queue.enqueue(async () => {
        order.push(label);
        await sleep(10);
      }, priority);

    const all = Promise.all([add('first'), add('low-1'), add('high-1', 5), add('low-2'), add('high-2', 5)]);
    await vi.advanceTimersByTimeAsync(50);
    await all;

    expect(order).toEqual(['first', 'high-1', 'high-2', 'low-1', 'low-2']);
  });

  it('resumes by itself when the rate window frees up', async () => {
    const queue = createQueue({ maxPerWindow: 3 });
    const task = vi.fn(async () => {});

    const all = Promise.all(Array.from({ length: 5 }, () => queue.enqueue(task)));
    expect(task).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(task).toHaveBeenCalledTimes(3);

    // No further enqueue happens here: only the queue's own timer can start the last two.
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(5);
    await all;
  });

  it('starts waiting tasks together after a pause, not one after another', async () => {
    const queue = createQueue({ maxConcurrent: 2, maxPerWindow: 2 });
    await Promise.all([queue.enqueue(async () => {}), queue.enqueue(async () => {})]);

    const all = Promise.all([queue.enqueue(() => sleep(100)), queue.enqueue(() => sleep(100))]);
    expect(queue.stats()).toMatchObject({ active: 0, queued: 2 });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.stats()).toMatchObject({ active: 2, queued: 0 });

    await vi.advanceTimersByTimeAsync(100);
    await all;
  });

  it('rejects with QueueFullError beyond maxQueued', async () => {
    const queue = createQueue({ maxConcurrent: 1, maxQueued: 1 });
    const running = queue.enqueue(() => sleep(100));
    const waiting = queue.enqueue(async () => 'waited');
    const overflow = vi.fn(async () => {});

    await expect(queue.enqueue(overflow)).rejects.toBeInstanceOf(QueueFullError);
    expect(queue.stats()).toMatchObject({ queued: 1, rejected: 1 });

    await vi.advanceTimersByTimeAsync(100);
    await running;
    await expect(waiting).resolves.toBe('waited');
    expect(overflow).not.toHaveBeenCalled();
  });

  it('accepts a task that can start at once even when maxQueued is 0', async () => {
    const queue = createQueue({ maxConcurrent: 1, maxQueued: 0 });
    const first = queue.enqueue(async () => {
      await sleep(100);
      return 'ran';
    });
    await expect(queue.enqueue(async () => {})).rejects.toBeInstanceOf(QueueFullError);

    await vi.advanceTimersByTimeAsync(100);
    await expect(first).resolves.toBe('ran');
    await expect(queue.enqueue(async () => 'also ran')).resolves.toBe('also ran');
  });

  it('tells each task how long it waited', async () => {
    const queue = createQueue({ maxConcurrent: 1 });
    const waits: number[] = [];
    const task = async (queuedMs: number) => {
      waits.push(queuedMs);
      await sleep(100);
    };

    const all = Promise.all([queue.enqueue(task), queue.enqueue(task), queue.enqueue(task)]);
    await vi.advanceTimersByTimeAsync(300);
    await all;

    expect(waits).toEqual([0, 100, 200]);
  });

  it('keeps going after a task fails', async () => {
    const queue = createQueue({ maxConcurrent: 1 });
    const failsAsync = queue.enqueue(async () => {
      throw new Error('boom');
    });
    // Not async, so it throws before returning a promise.
    const failsSync = queue.enqueue(() => {
      throw new Error('sync boom');
    });
    const next = queue.enqueue(async () => 'ok');

    await Promise.all([
      expect(failsAsync).rejects.toThrow('boom'),
      expect(failsSync).rejects.toThrow('sync boom'),
      expect(next).resolves.toBe('ok'),
    ]);
    expect(queue.stats().active).toBe(0);
  });

  it('rejects waiting tasks and leaves no timer behind on stop', async () => {
    const queue = createQueue({ maxPerWindow: 1 });
    await queue.enqueue(async () => {});
    const waiting = queue.enqueue(async () => {});
    expect(vi.getTimerCount()).toBe(1);

    queue.stop();

    await expect(waiting).rejects.toBeInstanceOf(QueueStoppedError);
    await expect(queue.enqueue(async () => {})).rejects.toBeInstanceOf(QueueStoppedError);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('with a start limit', () => {
    it('holds a task back until the limit allows it, and reports the whole wait', async () => {
      const reserve = vi.fn().mockResolvedValueOnce(5_000).mockResolvedValueOnce(2_000).mockResolvedValue(0);
      const queue = createQueue({ startLimit: { reserve } });
      const task = vi.fn(async (queuedMs: number) => queuedMs);
      const result = queue.enqueue(task);

      await vi.advanceTimersByTimeAsync(6_999);
      expect(task).not.toHaveBeenCalled();
      expect(queue.stats()).toMatchObject({ active: 0, queued: 1 });

      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toBe(7_000);
      expect(queue.stats()).toMatchObject({ active: 0, queued: 0 });
    });

    it('counts a held task in its own window from its real start', async () => {
      // Another instance used up the shared limit, then the storage of that limit goes away.
      const reserve = vi.fn().mockResolvedValueOnce(60_000).mockResolvedValue(0);
      const queue = createQueue({ maxConcurrent: 1, maxPerWindow: 1, startLimit: { reserve } });
      const startedAt: number[] = [];
      const task = async () => {
        startedAt.push(performance.now());
      };
      const both = Promise.all([queue.enqueue(task), queue.enqueue(task)]);

      await vi.advanceTimersByTimeAsync(120_000);
      await both;
      expect(startedAt[1]! - startedAt[0]!).toBe(60_000);
    });

    it('rejects a task that is held back when the queue stops', async () => {
      const queue = createQueue({ startLimit: { reserve: async () => 60_000 } });
      const task = vi.fn(async () => {});
      const rejected = expect(queue.enqueue(task)).rejects.toBeInstanceOf(QueueStoppedError);
      await vi.advanceTimersByTimeAsync(0);

      queue.stop();

      await rejected;
      expect(task).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(queue.stats()).toMatchObject({ active: 0, queued: 0 });
    });
  });
});
