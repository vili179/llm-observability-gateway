import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryCircuitBreaker } from '../../src/core/circuitBreaker.ts';
import { LlmService } from '../../src/core/llmService.ts';
import { RequestQueue } from '../../src/core/requestQueue.ts';
import { createApp } from '../../src/http/app.ts';
import { InMemoryRequestStore } from '../../src/store/requestStore.ts';
import type { Provider } from '../../src/types.ts';
import { ScriptedProvider, record, serverError } from '../helpers.ts';

const API_KEY = 'test-api-key';
const ADMIN_API_KEY = 'test-admin-key';
const ORIGIN = 'http://localhost:3000';

interface SetupOptions {
  providers?: Provider[];
  failureThreshold?: number;
  attemptTimeoutMs?: number;
  maxConcurrent?: number;
  maxQueued?: number;
}

function setup(options: SetupOptions = {}) {
  const store = new InMemoryRequestStore();
  const queue = new RequestQueue({
    maxConcurrent: options.maxConcurrent ?? 10,
    maxPerWindow: 1_000,
    windowMs: 60_000,
    maxQueued: options.maxQueued ?? 100,
  });
  const service = new LlmService({
    providers: options.providers ?? [new ScriptedProvider('a', ['ok'])],
    queue,
    store,
    prices: { 'a:a-model': { inputPerMTok: 1, outputPerMTok: 2 } },
    createBreaker: () =>
      new InMemoryCircuitBreaker({ failureThreshold: options.failureThreshold ?? 3, cooldownMs: 30_000 }),
    attemptTimeoutMs: options.attemptTimeoutMs ?? 5_000,
    maxOutputTokens: 256,
  });
  const log = vi.fn();
  const app = createApp({
    service,
    store,
    coordinationStatus: () => 'off',
    apiKey: API_KEY,
    adminApiKey: ADMIN_API_KEY,
    corsOrigins: [ORIGIN],
    log,
  });
  return { app, log, queue, store };
}

const generate = (app: Express, body: object = { prompt: 'hi' }) =>
  request(app).post('/api/generate').set('x-api-key', API_KEY).send(body);

const errorBody = (code: string) => ({ error: { code, message: expect.any(String) } });

describe('health', () => {
  it('reports liveness', async () => {
    const res = await request(setup().app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('is ready only while the store answers', async () => {
    const { app, store } = setup();
    const ready = await request(app).get('/api/ready');
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({ status: 'ready' });

    vi.spyOn(store, 'ping').mockRejectedValue(new Error('mongodb://internal-host is down'));
    const notReady = await request(app).get('/api/ready');
    expect(notReady.status).toBe(503);
    expect(notReady.body).toEqual(errorBody('not_ready'));
    expect(notReady.text).not.toContain('internal-host');
  });
});

describe('POST /api/generate', () => {
  it('answers with the result and its metrics, without echoing the prompt', async () => {
    const { app } = setup();
    const res = await generate(app, { prompt: '  a private prompt  ', priority: 9, providers: ['a'] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      requestId: expect.any(String),
      status: 'success',
      response: 'answer from a',
      provider: 'a',
      model: 'a-model',
      queueWaitMs: expect.any(Number),
      latencyMs: expect.any(Number),
      usage: { inputTokens: 10, outputTokens: 20 },
      costUsd: 0.00005,
      persisted: true,
      attempts: [expect.objectContaining({ provider: 'a', status: 'success' })],
    });
    expect(res.text).not.toContain('a private prompt');
  });

  it.each([
    ['no key', undefined],
    ['a wrong key', 'wrong'],
    ['the admin key', ADMIN_API_KEY],
  ])('refuses %s without calling a provider', async (_label, key) => {
    const provider = new ScriptedProvider('a', ['ok']);
    const { app } = setup({ providers: [provider] });
    const req = request(app).post('/api/generate').send({ prompt: 'hi' });
    if (key !== undefined) req.set('x-api-key', key);

    const res = await req;
    expect(res.status).toBe(401);
    expect(res.body).toEqual(errorBody('unauthorized'));
    expect(provider.calls).toBe(0);
  });

  it.each([
    ['a missing prompt', {}],
    ['a blank prompt', { prompt: '   ' }],
    ['a prompt that is too long', { prompt: 'x'.repeat(8_001) }],
    ['a priority out of range', { prompt: 'hi', priority: 10 }],
    ['a fractional priority', { prompt: 'hi', priority: 1.5 }],
    ['an empty provider list', { prompt: 'hi', providers: [] }],
    ['an unknown provider', { prompt: 'hi', providers: ['typo'] }],
    ['an unknown field', { prompt: 'hi', temperature: 1 }],
  ])('rejects %s', async (_label, body) => {
    const provider = new ScriptedProvider('a', ['ok']);
    const res = await generate(setup({ providers: [provider] }).app, body);
    expect(res.status).toBe(400);
    expect(res.body).toEqual(errorBody('invalid_request'));
    expect(provider.calls).toBe(0);
  });

  it('accepts the longest allowed prompt even when every character is escaped', async () => {
    const { app } = setup();
    const body = `{"prompt":"${'\\u4f60'.repeat(8_000)}"}`;
    const res = await request(app)
      .post('/api/generate')
      .set({ 'x-api-key': API_KEY, 'content-type': 'application/json' })
      .send(body);
    expect(res.status).toBe(200);
  });

  it.each([
    ['malformed JSON', '{"prompt":', 400, 'invalid_request'],
    ['an oversized body', JSON.stringify({ prompt: 'x'.repeat(100_000) }), 413, 'payload_too_large'],
  ])('rejects %s', async (_label, body, status, code) => {
    const res = await request(setup().app)
      .post('/api/generate')
      .set({ 'x-api-key': API_KEY, 'content-type': 'application/json' })
      .send(body);
    expect(res.status).toBe(status);
    expect(res.body).toEqual(errorBody(code));
  });

  it('answers 502 when every provider fails, and counts it as a failure', async () => {
    const { app } = setup({
      providers: [new ScriptedProvider('a', [serverError()]), new ScriptedProvider('b', [serverError()])],
    });

    const res = await generate(app);
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject(errorBody('all_providers_failed'));

    // The id leads from the error the caller saw to the stored attempts.
    const list = await request(app).get('/api/requests');
    expect(list.body.items[0].requestId).toBe(res.body.error.requestId);
    expect(list.body.items[0].attempts).toHaveLength(2);

    const stats = await request(app).get('/api/stats');
    expect(stats.body.totals).toMatchObject({ requests: 1, failed: 1, errorRate: 1, requestsWithUnknownTokens: 1 });
  });

  it('answers 503 when every breaker is open', async () => {
    const provider = new ScriptedProvider('a', [serverError()]);
    const { app } = setup({ providers: [provider], failureThreshold: 1 });
    await generate(app).expect(502);

    const res = await generate(app);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject(errorBody('no_provider_available'));
    expect(res.body.error.requestId).toEqual(expect.any(String));
    expect(provider.calls).toBe(1);
  });

  it('answers 503 with Retry-After when the queue is full', async () => {
    const provider = new ScriptedProvider('a', ['hang']);
    const { app } = setup({ providers: [provider], maxConcurrent: 1, maxQueued: 0, attemptTimeoutMs: 150 });
    // Supertest sends a request only once it is awaited or chained.
    const first = generate(app).then((res) => res);
    await vi.waitFor(() => expect(provider.calls).toBe(1));

    const res = await generate(app);
    expect(res.status).toBe(503);
    expect(res.body).toEqual(errorBody('queue_full'));
    expect(res.headers['retry-after']).toBe('5');
    const { body } = await request(app).get('/api/providers');
    expect(body.queue).toMatchObject({ rejected: 1 });
    expect((await first).status).toBe(502);
  });

  it('answers 503 while shutting down', async () => {
    const { app, queue } = setup();
    queue.stop();
    const res = await generate(app);
    expect(res.status).toBe(503);
    expect(res.body).toEqual(errorBody('shutting_down'));
  });
});

describe('GET /api/requests', () => {
  it('pages through every record exactly once', async () => {
    const { app, store } = setup();
    for (const requestId of ['r1', 'r2', 'r3', 'r4', 'r5']) {
      await store.save(record({ requestId }));
    }

    const pages: string[][] = [];
    let before: string | undefined;
    do {
      const res = await request(app).get('/api/requests').query({ limit: 2, ...(before && { before }) });
      expect(res.status).toBe(200);
      pages.push(res.body.items.map((item: { requestId: string }) => item.requestId));
      before = res.body.nextCursor ?? undefined;
    } while (before !== undefined);

    expect(pages).toEqual([['r5', 'r4'], ['r3', 'r2'], ['r1']]);
  });

  it.each([{ limit: 0 }, { limit: 201 }, { limit: 'many' }, { before: 'nope' }, { source: 'typo' }])(
    'rejects %o',
    async (query) => {
      const res = await request(setup().app).get('/api/requests').query(query);
      expect(res.status).toBe(400);
      expect(res.body).toEqual(errorBody('invalid_request'));
    },
  );

  it('filters by source', async () => {
    const { app, store } = setup();
    await store.save(record({ requestId: 'api' }));
    await store.save(record({ requestId: 'bench', source: 'benchmark' }));
    const res = await request(app).get('/api/requests').query({ source: 'benchmark' });
    expect(res.body.items).toMatchObject([{ requestId: 'bench' }]);
  });

  describe('privacy', () => {
    const SECRETS = ['private prompt', 'private answer', 'upstream detail'];
    let app: Express;

    beforeEach(async () => {
      const context = setup();
      app = context.app;
      const failed = { ...record().attempts[0]!, status: 'error' as const, errorMessage: 'upstream detail' };
      await context.store.save(
        record({ prompt: 'private prompt', response: 'private answer', attempts: [failed] }),
      );
    });

    it.each([
      ['no key', {}],
      ['a wrong key', { 'x-api-key': 'wrong' }],
    ])('withholds prompts, responses and upstream messages with %s', async (_label, headers) => {
      const res = await request(app).get('/api/requests').set(headers);
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).not.toHaveProperty('prompt');
      expect(res.body.items[0]).not.toHaveProperty('response');
      expect(res.body.items[0].attempts[0]).not.toHaveProperty('errorMessage');
      for (const secret of SECRETS) {
        expect(res.text).not.toContain(secret);
      }
    });

    it('includes them with the API key', async () => {
      const res = await request(app).get('/api/requests').set('x-api-key', API_KEY);
      expect(res.body.items[0]).toMatchObject({
        prompt: 'private prompt',
        response: 'private answer',
        attempts: [{ errorMessage: 'upstream detail' }],
      });
    });
  });
});

describe('GET /api/stats', () => {
  it.each([
    ['15m', 15, 1],
    ['1h', 60, 1],
    ['24h', 1_440, 15],
    ['7d', 10_080, 120],
  ])('covers the last %s', async (window, minutes, bucketMinutes) => {
    const { app, store } = setup();
    const stats = vi.spyOn(store, 'stats');
    const before = Date.now();
    await request(app).get('/api/stats').query({ window, source: 'api' }).expect(200);

    const options = stats.mock.calls[0]?.[0];
    expect(options).toMatchObject({ bucketMinutes, source: 'api' });
    const ageMs = (options?.since.getTime() ?? 0) + minutes * 60_000 - before;
    expect(ageMs).toBeGreaterThanOrEqual(0);
    expect(ageMs).toBeLessThan(5_000);
  });

  it('defaults to 24h and rejects an unknown window', async () => {
    const { app, store } = setup();
    const stats = vi.spyOn(store, 'stats');
    await request(app).get('/api/stats').expect(200);
    expect(stats.mock.calls[0]?.[0].bucketMinutes).toBe(15);
    await request(app).get('/api/stats').query({ window: '2h' }).expect(400);
  });
});

describe('GET /api/providers', () => {
  it('shows breaker states and queue counters', async () => {
    const res = await request(setup().app).get('/api/providers');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      providers: [
        { name: 'a', model: 'a-model', breaker: { state: 'closed', consecutiveFailures: 0, retryInMs: null } },
      ],
      queue: { active: 0, queued: 0, startsInWindow: 0, rejected: 0 },
      coordination: 'off',
    });
  });
});

describe('DELETE /api/requests', () => {
  it('needs the admin key', async () => {
    const { app, store } = setup();
    await store.save(record());

    await request(app).delete('/api/requests').expect(401);
    await request(app).delete('/api/requests').set('x-api-key', API_KEY).expect(401);
    expect((await store.list({ limit: 1 })).items).toHaveLength(1);

    const res = await request(app).delete('/api/requests').set('x-api-key', ADMIN_API_KEY);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 1 });
  });
});

describe('cross-cutting behaviour', () => {
  it('allows only configured origins', async () => {
    const { app } = setup();
    const allowed = await request(app).get('/api/health').set('origin', ORIGIN);
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);
    const other = await request(app).get('/api/health').set('origin', 'https://evil.example');
    expect(other.headers).not.toHaveProperty('access-control-allow-origin');
  });

  it('answers unknown routes with a JSON 404', async () => {
    const res = await request(setup().app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual(errorBody('not_found'));
  });

  it('logs internal errors but reveals nothing about them', async () => {
    const { app, log, store } = setup();
    const failure = new Error('secret connection string');
    vi.spyOn(store, 'stats').mockRejectedValue(failure);

    const res = await request(app).get('/api/stats');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'internal_error', message: 'internal error' } });
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
  });
});
