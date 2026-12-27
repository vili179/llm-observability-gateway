import { beforeEach, describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../../src/core/circuitBreaker.ts';
import type { Permit } from '../../src/core/circuitBreaker.ts';

const COOLDOWN_MS = 30_000;

describe('CircuitBreaker', () => {
  let clock: number;
  let breaker: CircuitBreaker;

  beforeEach(() => {
    clock = 1_000;
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: COOLDOWN_MS, now: () => clock });
  });

  function acquire(): Permit {
    const permit = breaker.acquire();
    if (permit === null) throw new Error('the breaker refused the call');
    return permit;
  }

  function fail(times: number) {
    for (let i = 0; i < times; i += 1) {
      breaker.recordFailure(acquire());
    }
  }

  /** Opens the breaker, waits out the cool-down and takes the trial slot. */
  function startTrial(): Permit {
    fail(3);
    clock += COOLDOWN_MS;
    return acquire();
  }

  it('starts closed and allows requests', () => {
    expect(breaker.acquire()).not.toBeNull();
    expect(breaker.snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryInMs: null });
  });

  it('opens after three consecutive failures', () => {
    fail(2);
    expect(breaker.acquire()).not.toBeNull();

    fail(1);
    expect(breaker.acquire()).toBeNull();
    expect(breaker.snapshot()).toEqual({
      state: 'open',
      consecutiveFailures: 3,
      retryInMs: COOLDOWN_MS,
    });
  });

  it('resets the failure count on success', () => {
    fail(2);
    breaker.recordSuccess(acquire());
    fail(2);
    expect(breaker.snapshot()).toMatchObject({ state: 'closed', consecutiveFailures: 2 });
  });

  it('allows exactly one trial once the cool-down has elapsed', () => {
    fail(3);

    clock += COOLDOWN_MS - 1;
    expect(breaker.acquire()).toBeNull();

    clock += 1;
    expect(breaker.acquire()).not.toBeNull();
    expect(breaker.snapshot().state).toBe('half_open');
    expect(breaker.acquire()).toBeNull();
  });

  it('closes after a successful trial', () => {
    breaker.recordSuccess(startTrial());
    expect(breaker.snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryInMs: null });
    expect(breaker.acquire()).not.toBeNull();
  });

  it('re-opens with a fresh cool-down after a failed trial', () => {
    const trial = startTrial();
    clock += 500;
    breaker.recordFailure(trial);
    expect(breaker.snapshot()).toMatchObject({ state: 'open', retryInMs: COOLDOWN_MS });
    expect(breaker.acquire()).toBeNull();
  });

  it('frees the trial slot on release without changing state', () => {
    breaker.release(startTrial());
    expect(breaker.snapshot().state).toBe('half_open');
    expect(breaker.acquire()).not.toBeNull();
    expect(breaker.acquire()).toBeNull();
  });

  describe('a call that started before the breaker opened', () => {
    const outcomes = [
      ['success', (permit: Permit) => breaker.recordSuccess(permit)],
      ['failure', (permit: Permit) => breaker.recordFailure(permit)],
      ['release', (permit: Permit) => breaker.release(permit)],
    ] as const;

    it.each(outcomes)('changes nothing while open: %s', (_label, settle) => {
      const late = acquire();
      fail(3);
      clock += 1_000;
      const before = breaker.snapshot();
      settle(late);
      expect(breaker.snapshot()).toEqual(before);
      expect(before).toMatchObject({ state: 'open', retryInMs: COOLDOWN_MS - 1_000 });
    });

    it.each(outcomes)('does not decide the trial or free its slot: %s', (_label, settle) => {
      const late = acquire();
      const trial = startTrial();

      settle(late);
      expect(breaker.snapshot().state).toBe('half_open');
      expect(breaker.acquire()).toBeNull();

      breaker.recordSuccess(trial);
      expect(breaker.snapshot().state).toBe('closed');
    });

    it('does not count after the breaker has closed again', () => {
      const late = acquire();
      breaker.recordSuccess(startTrial());
      breaker.recordFailure(late);
      expect(breaker.snapshot()).toMatchObject({ state: 'closed', consecutiveFailures: 0 });
    });
  });
});
