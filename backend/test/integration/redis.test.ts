import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LlmService } from '../../src/core/llmService.ts';
import { RequestQueue } from '../../src/core/requestQueue.ts';
import { connectCoordination } from '../../src/shared/coordination.ts';
import type { Coordination } from '../../src/shared/coordination.ts';
import { RedisCircuitBreaker } from '../../src/shared/redisCircuitBreaker.ts';
import { createRedisClient } from '../../src/shared/redisClient.ts';
import type { RedisClient } from '../../src/shared/redisClient.ts';
import { RedisStartLimit } from '../../src/shared/redisStartLimit.ts';
import { SharedState } from '../../src/shared/sharedState.ts';
import { InMemoryRequestStore } from '../../src/store/requestStore.ts';
import type { Provider } from '../../src/types.ts';
import { ScriptedProvider, serverError } from '../helpers.ts';
import { describeBreakerContract } from './breakerContract.ts';

const redisUrl = process.env['REDIS_URL'];
const COOLDOWN_MS = 30_000;
const LEASE_MS = 20_000;

/** All Redis tests share this file, because it runs one test at a time and some stop the whole server. */
describe.skipIf(!redisUrl)('Redis (needs REDIS_URL)', () => {
  const url = redisUrl ?? '';
  const prefix = `llm-obs-test:${randomUUID()}`;
  let client: RedisClient;
  let key: string;

  beforeAll(async () => {
    client = createRedisClient(url);
    client.on('error', () => {});
    await client.connect();
  });

  beforeEach(() => {
    key = `${prefix}:${randomUUID()}`;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    // Only the keys of this run: the server may hold other data.
    for await (const keys of client.scanIterator({ MATCH: `${prefix}*` })) {
      if (keys.length > 0) await client.del(keys);
    }
    client.destroy();
  });

  describeBreakerContract('Redis', (options) => new RedisCircuitBreaker({ ...options, client, key, trialLeaseMs: LEASE_MS }));

  describe('breaker shared by several instances', () => {
    let clock: number;
    const instance = () =>
      new RedisCircuitBreaker({ failureThreshold: 3, cooldownMs: COOLDOWN_MS, client, key, trialLeaseMs: LEASE_MS, now: () => clock });

    beforeEach(() => {
      clock = 1_000_000;
    });

    async function open(breaker = instance()) {
      for (let i = 0; i < 3; i += 1) {
        const permit = await breaker.acquire();
        if (permit) await breaker.recordFailure(permit);
      }
    }

    it('allows one trial in total when many calls arrive at once', async () => {
      await open();
      clock += COOLDOWN_MS;
      const instances = [instance(), instance(), instance()];
      const permits = await Promise.all(Array.from({ length: 30 }, (_, i) => instances[i % 3]?.acquire()));
      expect(permits.filter(Boolean)).toHaveLength(1);
    });

    it('gives the trial to another instance when its holder never reports back', async () => {
      await open();
      clock += COOLDOWN_MS;
      const lost = await instance().acquire();
      expect(lost).not.toBeNull();

      clock += LEASE_MS - 1;
      expect(await instance().acquire()).toBeNull();
      clock += 1;
      const second = await instance().acquire();
      expect(second).not.toBeNull();

      // The first holder was only slow. Its result must not decide the second trial.
      await instance().recordFailure(lost!);
      expect((await instance().snapshot()).state).toBe('half_open');
      await instance().recordSuccess(second!);
      expect((await instance().snapshot()).state).toBe('closed');
    });

    it('starts closed after Redis lost its data, and ignores permits from before', async () => {
      await open();
      clock += COOLDOWN_MS;
      const trial = await instance().acquire();
      await client.del(key);

      await instance().recordFailure(trial!);
      expect(await instance().snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryInMs: null });
      await open();
      await instance().recordSuccess(trial!);
      expect((await instance().snapshot()).state).toBe('open');
    });

    it('does not extend the cool-down when the clock of Redis is set back', async () => {
      await open();
      clock -= 3_600_000;
      expect(await instance().acquire()).not.toBeNull();
    });

    it('uses the clock of Redis by default, and lets the state expire', async () => {
      const breaker = new RedisCircuitBreaker({ failureThreshold: 3, cooldownMs: 100, client, key, trialLeaseMs: LEASE_MS });
      await open(breaker);
      expect(await breaker.acquire()).toBeNull();
      expect(await client.pTTL(key)).toBeGreaterThan(60_000);
      await vi.waitFor(async () => expect(await breaker.acquire()).not.toBeNull(), { interval: 20 });
    });
  });

  describe('start limit', () => {
    let clock: number;
    const limit = () =>
      new RedisStartLimit(new SharedState({ log: () => {} }), { client, key, maxPerWindow: 2, windowMs: 60_000, now: () => clock });

    it('allows the limit once for all instances, then says how long to wait', async () => {
      clock = 1_000_000;
      expect(await limit().reserve()).toBe(0);
      clock += 10_000;
      expect(await limit().reserve()).toBe(0);
      expect(await limit().reserve()).toBe(50_000);

      clock += 50_000;
      expect(await limit().reserve()).toBe(0);
      expect(await limit().reserve()).toBe(10_000);
    });

    it('does not block when the clock of Redis is set back', async () => {
      clock = 1_000_000_000;
      await limit().reserve();
      await limit().reserve();
      clock -= 3_600_000;
      expect(await limit().reserve()).toBe(0);
    });
  });

  describe('two gateway instances', () => {
    const opened: Coordination[] = [];

    /** A service with its own Redis connection, as in a process of its own. */
    async function gateway(providers: Provider[], options: { shared?: boolean; maxPerWindow?: number; windowMs?: number } = {}) {
      const { shared = true, maxPerWindow = 1_000, windowMs = 60_000 } = options;
      const queueOptions = { maxConcurrent: 10, maxPerWindow, windowMs, maxQueued: 100 };
      const coordination = await connectCoordination(
        {
          redisUrl: shared ? url : null,
          breaker: { failureThreshold: 3, cooldownMs: COOLDOWN_MS },
          queue: queueOptions,
          attemptTimeoutMs: 5_000,
        },
        key,
      );
      opened.push(coordination);
      const service = new LlmService({
        providers,
        queue: new RequestQueue({ ...queueOptions, startLimit: coordination.startLimit }),
        store: new InMemoryRequestStore(),
        prices: {},
        createBreaker: coordination.createBreaker,
        attemptTimeoutMs: 5_000,
        maxOutputTokens: 256,
      });
      return { service, coordination };
    }

    afterEach(() => {
      for (const coordination of opened.splice(0)) coordination.close();
    });

    const down = () => new ScriptedProvider('a', [serverError()]);
    const backup = () => new ScriptedProvider('b', ['ok']);

    // The first row documents the problem that Redis solves.
    it.each([
      { shared: false, callsOfSecond: 3 },
      { shared: true, callsOfSecond: 0 },
    ])('second instance calls a dead provider $callsOfSecond times (shared: $shared)', async ({ shared, callsOfSecond }) => {
      const [first, second] = [down(), down()];
      const one = await gateway([first, backup()], { shared });
      const two = await gateway([second, backup()], { shared });

      for (let i = 0; i < 5; i += 1) await one.service.generate({ prompt: 'hi' });
      for (let i = 0; i < 5; i += 1) await two.service.generate({ prompt: 'hi' });

      expect(first.calls).toBe(3);
      expect(second.calls).toBe(callsOfSecond);
    });

    it('stay within one rate limit together', async () => {
      const limits = { maxPerWindow: 4, windowMs: 500 };
      const starts: number[] = [];
      const provider: Provider = {
        name: 'a',
        model: 'a-model',
        generate: async () => {
          starts.push(performance.now());
          return { text: 'done', model: 'a-model', usage: null, finishReason: null };
        },
      };
      const one = await gateway([provider], limits);
      const two = await gateway([provider], limits);
      const results = await Promise.all(
        [one, two].flatMap(({ service }) => Array.from({ length: 4 }, () => service.generate({ prompt: 'hi' }))),
      );

      const begin = Math.min(...starts);
      // Half the window, because the two clocks involved do not tick together.
      expect(starts.filter((start) => start - begin < 250)).toHaveLength(4);
      expect(starts).toHaveLength(8);
      expect(results.filter(({ record }) => record.queueWaitMs > 250)).toHaveLength(4);
    });

    it('answer while Redis is frozen, then share state again', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { service, coordination } = await gateway([down(), backup()]);
      await service.generate({ prompt: 'warm up' });
      expect(coordination.status()).toBe('shared');

      await client.sendCommand(['CLIENT', 'PAUSE', '1500', 'ALL']);
      const startedAt = performance.now();
      for (let i = 0; i < 4; i += 1) {
        const { record } = await service.generate({ prompt: 'hi' });
        expect(record.finalProvider).toBe('b');
      }
      // One timeout of 250 ms for all four requests. Without the pause after a failure it would be
      // at least one per request.
      expect(performance.now() - startedAt).toBeLessThan(600);
      expect(coordination.status()).toBe('degraded');

      await vi.waitFor(
        async () => {
          await service.generate({ prompt: 'hi' });
          expect(coordination.status()).toBe('shared');
        },
        { timeout: 4_000, interval: 200 },
      );
      expect(log.mock.calls.map(([message]) => message)).toEqual([
        'Redis is unavailable, continuing with state of this instance only',
        'Redis is available again',
      ]);
    });

    it('recovers from a dropped connection', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { service, coordination } = await gateway([backup()]);
      await client.sendCommand(['CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes']);
      await vi.waitFor(
        async () => {
          const { record } = await service.generate({ prompt: 'hi' });
          expect(record.status).toBe('success');
          expect(coordination.status()).toBe('shared');
        },
        { timeout: 4_000, interval: 100 },
      );
    });
  });
});

describe('without a reachable Redis', () => {
  it('starts and works alone, and logs the reason once', { timeout: 10_000 }, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const coordination = await connectCoordination({
      // Port 1 is reserved, so nothing listens there.
      redisUrl: 'redis://127.0.0.1:1',
      breaker: { failureThreshold: 1, cooldownMs: COOLDOWN_MS },
      queue: { maxConcurrent: 1, maxPerWindow: 1, windowMs: 1_000, maxQueued: 0 },
      attemptTimeoutMs: 5_000,
    });
    const breaker = coordination.createBreaker(new ScriptedProvider('a', ['ok']));
    const permit = await breaker.acquire();
    await breaker.recordFailure(permit!);

    expect(await breaker.acquire()).toBeNull();
    expect(await coordination.startLimit?.reserve()).toBe(0);
    expect(coordination.status()).toBe('degraded');
    // Several attempts to connect have failed by now.
    expect(log.mock.calls.flat().filter((entry) => String(entry).includes('ECONNREFUSED'))).toHaveLength(1);
    coordination.close();
    vi.restoreAllMocks();
  });
});
