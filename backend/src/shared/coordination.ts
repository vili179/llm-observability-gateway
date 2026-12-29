import type { Config } from '../config.ts';
import { InMemoryCircuitBreaker } from '../core/circuitBreaker.ts';
import type { CircuitBreaker } from '../core/circuitBreaker.ts';
import type { StartLimit } from '../core/requestQueue.ts';
import type { Provider } from '../types.ts';
import { FallbackCircuitBreaker, RedisCircuitBreaker } from './redisCircuitBreaker.ts';
import { connectRedis } from './redisClient.ts';
import { RedisStartLimit } from './redisStartLimit.ts';
import { SharedState } from './sharedState.ts';

/** 'off' without Redis. 'degraded' while Redis is away and this instance works alone. */
export type CoordinationStatus = 'off' | 'shared' | 'degraded';

export interface Coordination {
  createBreaker: (provider: Provider) => CircuitBreaker;
  startLimit: StartLimit | undefined;
  status: () => CoordinationStatus;
  close: () => void;
}

type CoordinationConfig = Pick<Config, 'redisUrl' | 'breaker' | 'queue' | 'attemptTimeoutMs'>;

/** Added to the longest call, so a trial that ends in a timeout is still reported in time. */
const TRIAL_LEASE_MARGIN_MS = 5_000;

export async function connectCoordination(config: CoordinationConfig, keyPrefix = 'llm-obs'): Promise<Coordination> {
  const { redisUrl, breaker, queue, attemptTimeoutMs } = config;
  if (redisUrl === null) {
    return {
      createBreaker: () => new InMemoryCircuitBreaker(breaker),
      startLimit: undefined,
      status: () => 'off',
      close: () => {},
    };
  }

  const log = (...args: unknown[]) => console.error(...args);
  const client = await connectRedis(redisUrl, log);
  const sharedState = new SharedState({ log });
  return {
    createBreaker: ({ name, model }) => {
      // With the model in the key, instances on a new model do not inherit the breaker of a retired one.
      const key = `${keyPrefix}:breaker:${name}:${model}`;
      const shared = new RedisCircuitBreaker({
        ...breaker,
        client,
        key,
        trialLeaseMs: attemptTimeoutMs + TRIAL_LEASE_MARGIN_MS,
      });
      return new FallbackCircuitBreaker(sharedState, shared, breaker);
    },
    startLimit: new RedisStartLimit(sharedState, { ...queue, client, key: `${keyPrefix}:starts` }),
    status: () => (sharedState.available ? 'shared' : 'degraded'),
    // A graceful close would wait for a frozen Redis.
    close: () => client.destroy(),
  };
}
