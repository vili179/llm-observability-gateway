import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, loadPrices } from '../../src/config.ts';

const base = {
  API_KEY: 'a'.repeat(16),
  ADMIN_API_KEY: 'b'.repeat(16),
  PROVIDER_MODE: 'mock',
};

const load = (env: Record<string, string> = {}) => loadConfig({ ...base, ...env });

describe('loadConfig', () => {
  it('applies defaults when only the required variables are set', () => {
    expect(load()).toMatchObject({
      nodeEnv: 'development',
      port: 8888,
      mongo: null,
      redisUrl: null,
      otlpEndpoint: null,
      corsOrigins: [],
      providers: { mode: 'mock', jitterMs: 20, seed: 42 },
      pricesFile: 'config/prices.json',
      attemptTimeoutMs: 15_000,
      maxOutputTokens: 512,
      queue: { maxConcurrent: 4, maxPerWindow: 50, windowMs: 60_000, maxQueued: 100 },
      breaker: { failureThreshold: 3, cooldownMs: 30_000 },
    });
  });

  it('treats an empty value as missing', () => {
    expect(load({ PORT: '', MONGODB_URI: ' ' })).toMatchObject({ port: 8888, mongo: null });
    expect(() => load({ API_KEY: '' })).toThrow(/API_KEY/);
  });

  it('reads lists', () => {
    const config = load({
      CORS_ORIGINS: 'http://localhost:3000, https://app.example.com',
      MOCK_PROVIDERS: 'fast:10:0,flaky:50:0.5',
    });
    expect(config.corsOrigins).toEqual(['http://localhost:3000', 'https://app.example.com']);
    expect(config.providers).toMatchObject({
      mocks: [
        { name: 'fast', latencyMs: 10, failureRate: 0 },
        { name: 'flaky', latencyMs: 50, failureRate: 0.5 },
      ],
    });
  });

  it('enables real providers that have a key and a model, in PROVIDER_ORDER', () => {
    const { providers } = load({
      PROVIDER_MODE: 'real',
      PROVIDER_ORDER: 'gemini,openrouter,groq',
      GROQ_API_KEY: 'groq-key',
      GROQ_MODEL: 'groq-model',
      GEMINI_API_KEY: 'gemini-key',
      GEMINI_MODEL: 'gemini-model',
    });
    expect(providers).toEqual({
      mode: 'real',
      enabled: [
        { name: 'gemini', apiKey: 'gemini-key', model: 'gemini-model' },
        { name: 'groq', apiKey: 'groq-key', model: 'groq-model' },
      ],
    });
  });

  it('drops whitespace around a provider key, which a copied secret often has', () => {
    const { providers } = load({ PROVIDER_MODE: 'real', GROQ_API_KEY: ' groq-key\n', GROQ_MODEL: 'groq-model' });
    expect(providers).toMatchObject({ enabled: [{ name: 'groq', apiKey: 'groq-key' }] });
  });

  it.each([
    ['a missing API key', { API_KEY: '' }, 'API_KEY'],
    ['a short API key', { API_KEY: 'short' }, 'API_KEY'],
    ['a placeholder key', { ADMIN_API_KEY: 'replace-with-a-different-value' }, 'ADMIN_API_KEY'],
    ['one key for both roles', { ADMIN_API_KEY: base.API_KEY }, 'ADMIN_API_KEY'],
    ['a timeout above one hour', { ATTEMPT_TIMEOUT_MS: '3600001' }, 'ATTEMPT_TIMEOUT_MS'],
    ['no provider mode', { PROVIDER_MODE: '' }, 'PROVIDER_MODE'],
    ['a port that is not a number', { PORT: 'http' }, 'PORT'],
    ['an origin with a path', { CORS_ORIGINS: 'http://localhost:3000/' }, 'CORS_ORIGINS'],
    ['a wildcard origin', { CORS_ORIGINS: '*' }, 'CORS_ORIGINS'],
    ['a provider key without a model', { GROQ_API_KEY: 'groq-key' }, 'GROQ_MODEL'],
    ['a line break inside a provider key', { GEMINI_API_KEY: 'gem\nini', GEMINI_MODEL: 'm' }, 'GEMINI_API_KEY'],
    ['a non-ASCII provider key', { GROQ_API_KEY: 'groq\u2013key', GROQ_MODEL: 'm' }, 'GROQ_API_KEY'],
    ['an unknown provider name', { PROVIDER_ORDER: 'groq,typo' }, 'PROVIDER_ORDER'],
    ['a repeated provider name', { PROVIDER_ORDER: 'groq,groq' }, 'PROVIDER_ORDER'],
    ['real mode without any provider', { PROVIDER_MODE: 'real' }, 'PROVIDER_MODE'],
    ['a malformed mock provider', { MOCK_PROVIDERS: 'fast:10' }, 'MOCK_PROVIDERS'],
    ['a failure rate above 1', { MOCK_PROVIDERS: 'fast:10:2' }, 'MOCK_PROVIDERS'],
    ['a Redis address without a scheme', { REDIS_URL: 'redis-host:6379' }, 'REDIS_URL'],
    ['a collector address without a scheme', { OTEL_EXPORTER_OTLP_ENDPOINT: 'collector:4318' }, 'OTEL_EXPORTER_OTLP_ENDPOINT'],
    ['production without a database', { NODE_ENV: 'production' }, 'MONGODB_URI'],
  ])('rejects %s and names the variable', (_label, env, variable) => {
    expect(() => load(env)).toThrow(ConfigError);
    expect(() => load(env)).toThrow(new RegExp(`\\b${variable}:`));
  });

  it('reports every problem at once and never prints a value', () => {
    const attempt = () => load({ API_KEY: 'leaky-key', PORT: 'leaky-port', GROQ_API_KEY: 'leaky\nkey', REDIS_URL: 'http://:leaky@host' });
    expect(attempt).toThrow(/API_KEY[\s\S]*PORT|PORT[\s\S]*API_KEY/);
    expect(attempt).not.toThrow(/leaky/);
  });
});

describe('loadPrices', () => {
  const pathTo = (relative: string) => new URL(relative, import.meta.url).pathname;

  it('reads the committed price list', async () => {
    const prices = await loadPrices(pathTo('../../config/prices.json'));
    expect(prices['groq:openai/gpt-oss-20b']).toMatchObject({ inputPerMTok: 0.17, outputPerMTok: 0.36 });
    expect(prices['gemini:gemini-3.5-flash-lite']).toMatchObject({ inputPerMTok: 0.3, outputPerMTok: 2.5 });
  });

  it('returns no prices for a missing file, so cost is reported as unknown', async () => {
    await expect(loadPrices(pathTo('./no-such-file.json'))).resolves.toEqual({});
  });

  it('rejects a file with the wrong shape', async () => {
    await expect(loadPrices(pathTo('../../package.json'))).rejects.toBeInstanceOf(ConfigError);
  });
});
