import { ProviderError, classifyHttpStatus } from '../errors.ts';

export type FetchLike = typeof fetch;

/** Uses the error code only: the message of a fetch error can quote a header, and so the API key. */
function describeNetworkError(what: string, err: unknown): string {
  const cause = err instanceof Error ? err.cause : undefined;
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  return typeof code === 'string' ? `${what} (${code})` : what;
}

/** Throws ProviderError for every failure. */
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
    throw new ProviderError('network', describeNetworkError('request failed', err));
  }

  if (!res.ok) {
    const excerpt = (await res.text().catch(() => '')).slice(0, 200);
    throw new ProviderError(classifyHttpStatus(res.status), `HTTP ${res.status}: ${excerpt}`, res.status);
  }

  try {
    return await res.json();
  } catch (err) {
    if (signal.aborted) throw new ProviderError('timeout', 'attempt timed out while reading the body');
    // json() throws a SyntaxError only for a body that arrived whole and could not be parsed.
    if (!(err instanceof SyntaxError)) {
      throw new ProviderError('network', describeNetworkError('connection lost while reading the body', err), res.status);
    }
    throw new ProviderError('invalid_response', 'body was not valid JSON', res.status);
  }
}
