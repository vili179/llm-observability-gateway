import { randomUUID } from 'node:crypto';
import type { StartLimit } from '../core/requestQueue.ts';
import type { RedisClient } from './redisClient.ts';
import type { SharedState } from './sharedState.ts';

export interface RedisStartLimitOptions {
  client: RedisClient;
  key: string;
  maxPerWindow: number;
  windowMs: number;
  now?: () => number;
}

/**
 * One sliding window for all instances, because the providers' limits apply to all of them together.
 *
 * Allows every start while Redis is away. The queue still applies the limit per instance.
 */
export class RedisStartLimit implements StartLimit {
  readonly #sharedState: SharedState;
  readonly #options: RedisStartLimitOptions;

  constructor(sharedState: SharedState, options: RedisStartLimitOptions) {
    this.#sharedState = sharedState;
    this.#options = options;
  }

  reserve(): Promise<number> {
    const { client, key, maxPerWindow, windowMs, now } = this.#options;
    return this.#sharedState.run(
      () => client.reserveStart(key, now?.(), maxPerWindow, windowMs, randomUUID()),
      () => 0,
    );
  }
}
