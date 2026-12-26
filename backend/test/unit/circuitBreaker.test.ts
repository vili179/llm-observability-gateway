import { beforeEach, describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../../src/core/circuitBreaker.ts';

const COOLDOWN_MS = 30_000;

describe('CircuitBreaker', () => {
  let clock: number;
  let breaker: CircuitBreaker;

  beforeEach(() => {
    clock = 1_000;
    breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: COOLDOWN_MS, now: () => clock });
  });

  function fail(times: number) {
    for (let i = 0; i < times; i += 1) {
      breaker.recordFailure();
    }
  }

  /** Opens the breaker, waits out the cool-down and takes the trial slot. */
  function startTrial() {
    fail(3);
    clock += COOLDOWN_MS;
    expect(breaker.allowRequest()).toBe(true);
  }

  it('starts closed and allows requests', () => {
    expect(breaker.allowRequest()).toBe(true);
    expect(breaker.snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryAt: null });
  });

  it('opens after three consecutive failures', () => {
    fail(2);
    expect(breaker.allowRequest()).toBe(true);

    fail(1);
    expect(breaker.allowRequest()).toBe(false);
    expect(breaker.snapshot()).toEqual({
      state: 'open',
      consecutiveFailures: 3,
      retryAt: clock + COOLDOWN_MS,
    });
  });

  it('resets the failure count on success', () => {
    fail(2);
    breaker.recordSuccess();
    fail(2);
    expect(breaker.snapshot()).toMatchObject({ state: 'closed', consecutiveFailures: 2 });
  });

  it('allows exactly one trial once the cool-down has elapsed', () => {
    fail(3);

    clock += COOLDOWN_MS - 1;
    expect(breaker.allowRequest()).toBe(false);

    clock += 1;
    expect(breaker.allowRequest()).toBe(true);
    expect(breaker.snapshot().state).toBe('half_open');
    expect(breaker.allowRequest()).toBe(false);
  });

  it('closes after a successful trial', () => {
    startTrial();
    breaker.recordSuccess();
    expect(breaker.snapshot()).toEqual({ state: 'closed', consecutiveFailures: 0, retryAt: null });
    expect(breaker.allowRequest()).toBe(true);
  });

  it('re-opens with a fresh cool-down after a failed trial', () => {
    startTrial();
    clock += 500;
    breaker.recordFailure();
    expect(breaker.snapshot()).toMatchObject({ state: 'open', retryAt: clock + COOLDOWN_MS });
    expect(breaker.allowRequest()).toBe(false);
  });

  it('frees the trial slot on release without changing state', () => {
    startTrial();
    breaker.release();
    expect(breaker.snapshot().state).toBe('half_open');
    expect(breaker.allowRequest()).toBe(true);
    expect(breaker.allowRequest()).toBe(false);
  });

  it('ignores results reported while open', () => {
    fail(3);
    const opened = breaker.snapshot();

    clock += 1_000;
    breaker.recordFailure();
    expect(breaker.snapshot()).toEqual(opened);
    breaker.recordSuccess();
    expect(breaker.snapshot()).toEqual(opened);
  });
});
