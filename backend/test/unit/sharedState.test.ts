import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryCircuitBreaker } from '../../src/core/circuitBreaker.ts';
import { FallbackCircuitBreaker } from '../../src/shared/redisCircuitBreaker.ts';
import { SharedState } from '../../src/shared/sharedState.ts';

const broken = async () => {
  throw new Error('no connection');
};

describe('SharedState', () => {
  let clock: number;
  let log: ReturnType<typeof vi.fn<(message: string, err?: unknown) => void>>;
  let state: SharedState;

  beforeEach(() => {
    clock = 0;
    log = vi.fn();
    state = new SharedState({ log, now: () => clock });
  });

  it('tries a broken Redis once per interval and logs only the changes', async () => {
    const shared = vi.fn(broken);
    for (let i = 0; i < 5; i += 1) {
      expect(await state.run<string>(shared, () => 'own')).toBe('own');
    }
    expect(shared).toHaveBeenCalledTimes(1);
    expect(state.available).toBe(false);

    clock += 1_000;
    await state.run<string>(shared, () => 'own');
    expect(shared).toHaveBeenCalledTimes(2);

    clock += 1_000;
    expect(await state.run(async () => 'shared', () => 'own')).toBe('shared');
    expect(state.available).toBe(true);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('lets one call test a frozen Redis while the others go on', async () => {
    await state.run<string>(broken, () => 'own');
    clock += 1_000;
    const probe = state.run(() => new Promise<string>(() => {}), () => 'own');
    const other = state.run(async () => 'shared', () => 'own');
    expect(await Promise.race([probe, other])).toBe('own');
  });
});

describe('FallbackCircuitBreaker', () => {
  const options = { failureThreshold: 1, cooldownMs: 30_000 };

  it('reports a result only to the breaker that allowed the call', async () => {
    let clock = 0;
    const shared = new InMemoryCircuitBreaker(options);
    const breaker = new FallbackCircuitBreaker(new SharedState({ log: () => {}, now: () => clock }), shared, options);
    const fromShared = await breaker.acquire();

    vi.spyOn(shared, 'acquire').mockImplementation(broken);
    const own = await breaker.acquire();
    await breaker.recordFailure(own!);
    expect((await breaker.snapshot()).state).toBe('open');
    expect((await shared.snapshot()).state).toBe('closed');

    clock += 1_000;
    await breaker.recordFailure(fromShared!);
    expect((await shared.snapshot()).state).toBe('open');
  });
});
