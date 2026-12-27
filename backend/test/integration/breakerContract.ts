import { beforeEach, describe, expect, it } from 'vitest';
import type { CircuitBreaker, CircuitBreakerOptions, Permit } from '../../src/core/circuitBreaker.ts';

const COOLDOWN_MS = 30_000;

/** Behaviour every CircuitBreaker must share, wherever it keeps its state. */
export function describeBreakerContract(name: string, create: (options: CircuitBreakerOptions) => CircuitBreaker): void {
  describe(`${name} breaker contract`, () => {
    let clock: number;
    let breaker: CircuitBreaker;

    beforeEach(() => {
      clock = 1_000;
      breaker = create({ failureThreshold: 3, cooldownMs: COOLDOWN_MS, now: () => clock });
    });

    async function acquire(): Promise<Permit> {
      const permit = await breaker.acquire();
      if (permit === null) throw new Error('the breaker refused the call');
      return permit;
    }

    async function fail(times: number) {
      for (let i = 0; i < times; i += 1) {
        await breaker.recordFailure(await acquire());
      }
    }

    /** Opens the breaker, waits out the cool-down and takes the trial slot. */
    async function startTrial(): Promise<Permit> {
      await fail(3);
      clock += COOLDOWN_MS;
      return acquire();
    }

    it('starts closed and allows requests', async () => {
      expect(await breaker.acquire()).not.toBeNull();
      expect(await breaker.snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryInMs: null });
    });

    it('opens after three consecutive failures', async () => {
      await fail(2);
      expect(await breaker.acquire()).not.toBeNull();

      await fail(1);
      expect(await breaker.acquire()).toBeNull();
      expect(await breaker.snapshot()).toEqual({
        state: 'open',
        consecutiveFailures: 3,
        retryInMs: COOLDOWN_MS,
      });
    });

    it('resets the failure count on success', async () => {
      await fail(2);
      await breaker.recordSuccess(await acquire());
      await fail(2);
      expect(await breaker.snapshot()).toMatchObject({ state: 'closed', consecutiveFailures: 2 });
    });

    it('allows exactly one trial once the cool-down has elapsed', async () => {
      await fail(3);

      clock += COOLDOWN_MS - 1;
      expect(await breaker.acquire()).toBeNull();

      clock += 1;
      expect(await breaker.acquire()).not.toBeNull();
      expect((await breaker.snapshot()).state).toBe('half_open');
      expect(await breaker.acquire()).toBeNull();
    });

    it('closes after a successful trial', async () => {
      await breaker.recordSuccess(await startTrial());
      expect(await breaker.snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryInMs: null });
      expect(await breaker.acquire()).not.toBeNull();
    });

    it('re-opens with a fresh cool-down after a failed trial', async () => {
      const trial = await startTrial();
      clock += 500;
      await breaker.recordFailure(trial);
      expect(await breaker.snapshot()).toMatchObject({ state: 'open', retryInMs: COOLDOWN_MS });
      expect(await breaker.acquire()).toBeNull();
    });

    it('frees the trial slot on release without changing state', async () => {
      await breaker.release(await startTrial());
      expect((await breaker.snapshot()).state).toBe('half_open');
      expect(await breaker.acquire()).not.toBeNull();
      expect(await breaker.acquire()).toBeNull();
    });

    describe('a call that started before the breaker opened', () => {
      const outcomes = [
        ['success', (permit: Permit) => breaker.recordSuccess(permit)],
        ['failure', (permit: Permit) => breaker.recordFailure(permit)],
        ['release', (permit: Permit) => breaker.release(permit)],
      ] as const;

      it.each(outcomes)('changes nothing while open: %s', async (_label, settle) => {
        const late = await acquire();
        await fail(3);
        clock += 1_000;
        const before = await breaker.snapshot();
        await settle(late);
        expect(await breaker.snapshot()).toEqual(before);
        expect(before).toMatchObject({ state: 'open', retryInMs: COOLDOWN_MS - 1_000 });
      });

      it.each(outcomes)('does not decide the trial or free its slot: %s', async (_label, settle) => {
        const late = await acquire();
        const trial = await startTrial();

        await settle(late);
        expect((await breaker.snapshot()).state).toBe('half_open');
        expect(await breaker.acquire()).toBeNull();

        await breaker.recordSuccess(trial);
        expect((await breaker.snapshot()).state).toBe('closed');
      });

      it('does not count after the breaker has closed again', async () => {
        const late = await acquire();
        await breaker.recordSuccess(await startTrial());
        await breaker.recordFailure(late);
        expect(await breaker.snapshot()).toMatchObject({ state: 'closed', consecutiveFailures: 0 });
      });
    });
  });
}
