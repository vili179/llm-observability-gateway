import { describe, expect, it } from 'vitest';
import { ProviderError, classifyHttpStatus, countsAgainstBreaker, toProviderError } from '../../src/errors.ts';
import type { ErrorType } from '../../src/types.ts';

describe('classifyHttpStatus', () => {
  it.each([
    [400, 'bad_request'],
    [401, 'auth'],
    [403, 'auth'],
    [404, 'not_found'],
    [408, 'timeout'],
    [413, 'bad_request'],
    [429, 'rate_limited'],
    [500, 'server_error'],
    [503, 'server_error'],
    [504, 'timeout'],
  ] as const)('classifies %i as %s', (status, expected) => {
    expect(classifyHttpStatus(status)).toBe(expected);
  });
});

describe('countsAgainstBreaker', () => {
  it('counts every error type except bad_request', () => {
    // Record<ErrorType, ...> forces a decision here whenever a new error type is added.
    const expected: Record<ErrorType, boolean> = {
      timeout: true,
      rate_limited: true,
      auth: true,
      not_found: true,
      bad_request: false,
      server_error: true,
      network: true,
      invalid_response: true,
      breaker_open: true,
    };
    const actual = Object.fromEntries(
      (Object.keys(expected) as ErrorType[]).map((type) => [type, countsAgainstBreaker(new ProviderError(type, 'failed'))]),
    );
    expect(actual).toEqual(expected);
  });

  it('does not count a failure that the prompt caused', () => {
    const error = new ProviderError('invalid_response', 'empty content', 200, { causedByPrompt: true });
    expect(countsAgainstBreaker(error)).toBe(false);
  });
});

describe('toProviderError', () => {
  it('returns an existing ProviderError unchanged, even after an abort', () => {
    const original = new ProviderError('rate_limited', 'Too many requests', 429);
    expect(toProviderError(original, AbortSignal.abort())).toBe(original);
    expect(original).toMatchObject({ type: 'rate_limited', httpStatus: 429 });
  });

  it('reports timeout when our signal aborted the call', () => {
    const result = toProviderError(new Error('This operation was aborted'), AbortSignal.abort());
    expect(result).toBeInstanceOf(ProviderError);
    expect(result).toMatchObject({ type: 'timeout', httpStatus: null });
  });

  it('reports network for any other failure', () => {
    const result = toProviderError(new TypeError('fetch failed'), new AbortController().signal);
    expect(result).toBeInstanceOf(ProviderError);
    expect(result).toMatchObject({ type: 'network', message: 'fetch failed', httpStatus: null });
  });
});
