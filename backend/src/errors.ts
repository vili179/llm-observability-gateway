import type { ErrorType } from './types.ts';

export class ProviderError extends Error {
  readonly type: ErrorType;
  /** Null when no response headers arrived, e.g. a timeout or a DNS failure. */
  readonly httpStatus: number | null;
  /** The provider worked, but blocked this prompt or used up the token limit on it. */
  readonly causedByPrompt: boolean;

  constructor(
    type: ErrorType,
    message: string,
    httpStatus: number | null = null,
    { causedByPrompt = false }: { causedByPrompt?: boolean } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
    this.type = type;
    this.httpStatus = httpStatus;
    this.causedByPrompt = causedByPrompt;
  }
}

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
  if (status === 408 || status === 504) {
    return 'timeout';
  }
  if (status >= 400 && status < 500) {
    return 'bad_request';
  }
  return 'server_error';
}

/** Otherwise a few bad prompts could open the breaker of a healthy provider. */
export function countsAgainstBreaker(error: ProviderError): boolean {
  return error.type !== 'bad_request' && !error.causedByPrompt;
}

export function toProviderError(err: unknown, signal: AbortSignal): ProviderError {
  if (err instanceof ProviderError) {
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (signal.aborted) {
    return new ProviderError('timeout', message);
  }
  return new ProviderError('network', message);
}
