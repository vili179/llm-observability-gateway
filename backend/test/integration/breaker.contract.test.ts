import { InMemoryCircuitBreaker } from '../../src/core/circuitBreaker.ts';
import { describeBreakerContract } from './breakerContract.ts';

describeBreakerContract('in-memory', (options) => new InMemoryCircuitBreaker(options));
