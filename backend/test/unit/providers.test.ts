import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GeminiProvider } from '../../src/providers/gemini.ts';
import type { FetchLike } from '../../src/providers/httpJson.ts';
import { OpenAiCompatibleProvider, toTokenUsage } from '../../src/providers/openaiCompatible.ts';

interface RecordedCall {
  url: string;
  headers: Headers;
  body: unknown;
}

function loadFixture(name: string) {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}

/** Records each call and answers with a real Response, so status and body handling are exercised. */
function fakeFetch(body: unknown, status = 200) {
  const calls: RecordedCall[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

const options = () => ({ signal: new AbortController().signal, maxOutputTokens: 256 });

describe('toTokenUsage', () => {
  it('reads token counts from a captured Groq response', () => {
    const fixture = loadFixture('groq-success.json');
    const result = { usage: toTokenUsage(fixture.usage) };
    expect(result.usage).toEqual({ inputTokens: 78, outputTokens: 32 });
  });

  it('returns null, not zero, when the provider omits usage', () => {
    expect(toTokenUsage(undefined)).toBeNull();
  });
});

describe('OpenAiCompatibleProvider', () => {
  const chatBody = (content: string | null, extra: object = {}) => ({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    ...extra,
  });
  const create = (fetchImpl: FetchLike) =>
    new OpenAiCompatibleProvider({
      name: 'groq',
      baseUrl: 'https://llm.test/v1',
      apiKey: 'test-key',
      model: 'test-model',
      extraHeaders: { 'x-title': 'observability' },
      extraBody: { reasoning_effort: 'low' },
      fetchImpl,
    });

  it('sends the chat completions request and returns text and usage', async () => {
    const { calls, fetchImpl } = fakeFetch(
      chatBody('hello', { usage: { prompt_tokens: 5, completion_tokens: 2 } }),
    );

    const result = await create(fetchImpl).generate('hi', options());

    expect(result).toEqual({
      text: 'hello',
      model: 'test-model',
      usage: { inputTokens: 5, outputTokens: 2 },
      finishReason: 'stop',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://llm.test/v1/chat/completions');
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer test-key');
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
    expect(calls[0]?.headers.get('x-title')).toBe('observability');
    expect(calls[0]?.body).toEqual({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      max_completion_tokens: 256,
      temperature: 0,
      reasoning_effort: 'low',
    });
  });

  it('parses a captured Groq response', async () => {
    const { fetchImpl } = fakeFetch(loadFixture('groq-success.json'));
    await expect(create(fetchImpl).generate('hi', options())).resolves.toMatchObject({
      text: 'pong',
      usage: { inputTokens: 78, outputTokens: 32 },
    });
  });

  it('reports usage as null when the provider omits it', async () => {
    const { fetchImpl } = fakeFetch(chatBody('hello'));
    await expect(create(fetchImpl).generate('hi', options())).resolves.toMatchObject({ usage: null });
  });

  it('keeps the finish reason, so that a truncated answer can be recognised', async () => {
    const { fetchImpl } = fakeFetch({ choices: [{ message: { content: 'half an ans' }, finish_reason: 'length' }] });
    await expect(create(fetchImpl).generate('hi', options())).resolves.toMatchObject({
      text: 'half an ans',
      finishReason: 'length',
    });
  });

  it('classifies HTTP 429 as rate_limited and keeps the status', async () => {
    const { fetchImpl } = fakeFetch({ error: { message: 'slow down' } }, 429);
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'rate_limited',
      httpStatus: 429,
    });
  });

  it('rejects an error object inside a 200 body with its message', async () => {
    const { fetchImpl } = fakeFetch({ error: { message: 'upstream unavailable' } });
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'invalid_response',
      message: 'upstream unavailable',
      httpStatus: 200,
    });
  });

  it.each([
    [429, 'rate_limited'],
    [400, 'bad_request'],
    [502, 'server_error'],
    ['429', 'rate_limited'],
    ['rate_limit_exceeded', 'invalid_response'],
    [0, 'invalid_response'],
  ])('classifies an error with code %s inside a 200 body as %s', async (code, type) => {
    const { fetchImpl } = fakeFetch({ error: { code, message: 'from upstream' } });
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type,
      message: expect.stringContaining('from upstream'),
      // What the HTTP response really said.
      httpStatus: 200,
    });
  });

  it('rejects a partial answer that ended in an upstream error', async () => {
    const { fetchImpl } = fakeFetch({
      choices: [
        { message: { content: 'half an ans' }, finish_reason: 'error', error: { code: 502, message: 'upstream lost' } },
      ],
    });
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'server_error',
      message: expect.stringContaining('upstream lost'),
      httpStatus: 200,
    });
  });

  it('rejects a partial answer whose finish reason is error, without any detail', async () => {
    const { fetchImpl } = fakeFetch({ choices: [{ message: { content: 'half' }, finish_reason: 'error' }] });
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({ type: 'invalid_response' });
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', ' \n\t'],
    ['null', null],
  ])('rejects %s content and names the finish reason', async (_label, content) => {
    const { fetchImpl } = fakeFetch(chatBody(content));
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'invalid_response',
      message: expect.stringContaining('stop'),
      httpStatus: 200,
    });
  });

  it.each([
    ['length', true],
    ['content_filter', true],
    ['stop', false],
    [null, false],
  ])('with finish reason %s and no content, sets causedByPrompt to %s', async (reason, causedByPrompt) => {
    const { fetchImpl } = fakeFetch({ choices: [{ message: { content: '' }, finish_reason: reason }] });
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({ causedByPrompt });
  });

  it.each([
    ['a wrong shape', { choices: 'nope' }],
    ['a non-JSON body', '<html>'],
  ])('rejects %s as invalid_response', async (_label, body) => {
    const { fetchImpl } = fakeFetch(body);
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'invalid_response',
    });
  });

  it('cancels the in-flight fetch and reports a timeout when the signal aborts', async () => {
    const controller = new AbortController();
    // Settles only through the signal, so this test hangs if the adapter does not forward it.
    const fetchImpl: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });

    const pending = create(fetchImpl).generate('hi', { signal: controller.signal, maxOutputTokens: 256 });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ type: 'timeout', httpStatus: null });
  });

  it('classifies a rejected fetch as network and names the cause', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) });
    };
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'network',
      message: 'request failed (ECONNRESET)',
      httpStatus: null,
    });
  });

  it('classifies a connection lost while reading the body as network', async () => {
    const lost = new TypeError('terminated', { cause: Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' }) });
    const fetchImpl: FetchLike = async () =>
      new Response(new ReadableStream({ start: (controller) => controller.error(lost) }));
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'network',
      message: 'connection lost while reading the body (UND_ERR_SOCKET)',
      httpStatus: 200,
    });
  });

  it('never repeats the key when fetch rejects the header that holds it', async () => {
    // The real fetch quotes an invalid header value in its error. It fails before any network access.
    const provider = new OpenAiCompatibleProvider({
      name: 'groq',
      baseUrl: 'https://llm.test/v1',
      apiKey: 'secret\nkey',
      model: 'test-model',
    });
    const error = await provider.generate('hi', options()).catch((err: unknown) => err);
    expect(error).toMatchObject({ type: 'network' });
    expect(String(error)).not.toContain('secret');
  });
});

describe('GeminiProvider', () => {
  const create = (fetchImpl: FetchLike) =>
    new GeminiProvider({ apiKey: 'test-key', model: 'test-model', fetchImpl });

  it('sends the key in a header and never in the URL', async () => {
    const { calls, fetchImpl } = fakeFetch(loadFixture('gemini-success.json'));

    await create(fetchImpl).generate('hi', options());

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent',
    );
    expect(calls[0]?.url).not.toContain('test-key');
    expect(calls[0]?.headers.get('x-goog-api-key')).toBe('test-key');
    expect(calls[0]?.body).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      generationConfig: { maxOutputTokens: 256, temperature: 0 },
    });
  });

  it('parses a captured Gemini response', async () => {
    const { fetchImpl } = fakeFetch(loadFixture('gemini-success.json'));
    await expect(create(fetchImpl).generate('hi', options())).resolves.toEqual({
      text: 'pong',
      model: 'test-model',
      usage: { inputTokens: 7, outputTokens: 1 },
      finishReason: 'STOP',
    });
  });

  it('joins text parts, skips thoughts and bills thinking tokens as output', async () => {
    const { fetchImpl } = fakeFetch({
      candidates: [
        { content: { parts: [{ text: 'plan', thought: true }, { text: 'Hello, ' }, { text: 'world' }] } },
      ],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, thoughtsTokenCount: 20 },
    });
    await expect(create(fetchImpl).generate('hi', options())).resolves.toMatchObject({
      text: 'Hello, world',
      usage: { inputTokens: 5, outputTokens: 23 },
    });
  });

  it('reports usage as null when usageMetadata is absent', async () => {
    const { fetchImpl } = fakeFetch({ candidates: [{ content: { parts: [{ text: 'hello' }] } }] });
    await expect(create(fetchImpl).generate('hi', options())).resolves.toMatchObject({ usage: null });
  });

  it.each([
    ['block reason', { promptFeedback: { blockReason: 'SAFETY' } }, 'SAFETY'],
    ['finish reason', { candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'MAX_TOKENS'],
  ])('names the %s when there is no text', async (_label, body, reason) => {
    const { fetchImpl } = fakeFetch(body);
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'invalid_response',
      message: expect.stringContaining(reason),
      httpStatus: 200,
    });
  });

  it.each([
    ['a blocked prompt', { promptFeedback: { blockReason: 'OTHER' } }, true],
    ['a blocked answer', { candidates: [{ finishReason: 'SAFETY' }] }, true],
    ['an answer cut off before its first word', { candidates: [{ finishReason: 'MAX_TOKENS' }] }, true],
    ['an empty answer that ended normally', { candidates: [{ finishReason: 'STOP' }] }, false],
    ['a body without candidates', {}, false],
  ])('for %s, tells the prompt and the provider apart', async (_label, body, causedByPrompt) => {
    const { fetchImpl } = fakeFetch(body);
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({ causedByPrompt });
  });

  it('classifies HTTP 404 as not_found', async () => {
    const { fetchImpl } = fakeFetch({ error: { message: 'model not found' } }, 404);
    await expect(create(fetchImpl).generate('hi', options())).rejects.toMatchObject({
      type: 'not_found',
      httpStatus: 404,
    });
  });
});
