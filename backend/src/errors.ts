import type { ErrorType } from './types.ts';

export class ProviderError extends Error {
  readonly type: ErrorType;
  /** Null when no HTTP response arrived, e.g. a timeout or a DNS failure. */
  readonly httpStatus: number | null;

  constructor(type: ErrorType, message: string, httpStatus: number | null = null) {
    super(message);
    this.name = 'ProviderError';
    this.type = type;
    this.httpStatus = httpStatus;
  }
}

/** Maps a provider's non-2xx HTTP status to our error vocabulary. */
export function classifyHttpStatus(status: number): ErrorType {
  if (status === 401 || status === 403) {
    return 'auth';
  }
  if (status === 404) {
    return 'not_found';
  }
  if (status === 429) {
    return 'rate_limited';
  }
  // Must precede the range check: 408 is also a 4xx.
  if (status === 408 || status === 504) {
    return 'timeout';
  }
  if (status >= 400 && status < 500) {
    return 'bad_request';
  }
  // Unexpected statuses land here too, so they still count against the provider's breaker.
  return 'server_error';
}

/**
 * A bad_request is the caller's fault, not the provider's: counting it would let
 * one malformed prompt open the breaker of a healthy provider.
 */
export function countsAgainstBreaker(type: ErrorType): boolean {
  return type !== 'bad_request';
}

/** Normalizes anything thrown during a provider call, so callers handle one error shape. */
export function toProviderError(err: unknown, signal: AbortSignal): ProviderError {
  // Checked first: a classified error is more specific than the abort state.
  if (err instanceof ProviderError) {
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (signal.aborted) {
    return new ProviderError('timeout', message);
  }
  return new ProviderError('network', message);
}
