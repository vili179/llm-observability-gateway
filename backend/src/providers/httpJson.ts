import { ProviderError, classifyHttpStatus } from '../errors.ts';

export type FetchLike = typeof fetch;

/**
 * Only the error code, e.g. ECONNRESET. The message is stored with the request, and fetch quotes an
 * invalid header value in its own message, which here would be the API key.
 */
function describeNetworkError(err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  return typeof code === 'string' ? `request failed (${code})` : 'request failed';
}

/**
 * POST JSON and return the parsed JSON body.
 * Throws ProviderError for every failure, so callers never see a raw fetch error.
 * The signal cancels the TCP request itself, not just our wait for it.
 */
export async function postJson(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw new ProviderError('timeout', 'attempt timed out and was cancelled');
    throw new ProviderError('network', describeNetworkError(err));
  }

  if (!res.ok) {
    // Keep a short excerpt for debugging. Never log request headers: they hold the API key.
    const excerpt = (await res.text().catch(() => '')).slice(0, 200);
    throw new ProviderError(classifyHttpStatus(res.status), `HTTP ${res.status}: ${excerpt}`, res.status);
  }

  try {
    return await res.json();
  } catch {
    if (signal.aborted) throw new ProviderError('timeout', 'attempt timed out while reading the body');
    throw new ProviderError('invalid_response', 'body was not valid JSON', res.status);
  }
}
