import { describe, expect, it, vi } from 'vitest';
import { buildProviders } from '../../src/providers/build.ts';
import { MockProvider, seededRandom } from '../../src/providers/mock.ts';

const options = (signal = new AbortController().signal) => ({ signal, maxOutputTokens: 256 });

function create(overrides: Partial<ConstructorParameters<typeof MockProvider>[0]> = {}) {
  return new MockProvider({ name: 'm', latencyMs: 0, jitterMs: 0, failureRate: 0, seed: 1, ...overrides });
}

describe('seededRandom', () => {
  it('repeats the same sequence for the same seed', () => {
    const draw = (seed: number) => Array.from({ length: 5 }, seededRandom(seed));
    expect(draw(42)).toEqual(draw(42));
    expect(draw(42)).not.toEqual(draw(43));
    for (const value of draw(42)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe('MockProvider', () => {
  it('answers with text and usage', async () => {
    await expect(create().generate('hello', options())).resolves.toEqual({
      text: 'mock answer from m',
      model: 'mock-model',
      usage: { inputTokens: 2, outputTokens: 5 },
      finishReason: 'stop',
    });
  });

  it('fails at about the configured rate, repeatably', async () => {
    const run = async () => {
      const provider = create({ failureRate: 0.3 });
      const results = await Promise.allSettled(
        Array.from({ length: 1_000 }, () => provider.generate('hi', options())),
      );
      return results.map((result) => result.status);
    };
    const first = await run();
    const failures = first.filter((status) => status === 'rejected').length;
    expect(failures).toBeGreaterThan(250);
    expect(failures).toBeLessThan(350);
    expect(await run()).toEqual(first);
  });

  it('reports a failure as server_error', async () => {
    await expect(create({ failureRate: 1 }).generate('hi', options())).rejects.toMatchObject({
      type: 'server_error',
      httpStatus: 503,
    });
  });

  it('stops waiting when aborted', async () => {
    const controller = new AbortController();
    const pending = create({ latencyMs: 60_000 }).generate('hi', options(controller.signal));
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
});

describe('buildProviders', () => {
  it('builds real providers in the configured order', () => {
    const providers = buildProviders({
      mode: 'real',
      enabled: [
        { name: 'openrouter', apiKey: 'k1', model: 'm1' },
        { name: 'gemini', apiKey: 'k2', model: 'm2' },
        { name: 'groq', apiKey: 'k3', model: 'm3' },
      ],
    });
    expect(providers.map(({ name, model }) => [name, model])).toEqual([
      ['openrouter', 'm1'],
      ['gemini', 'm2'],
      ['groq', 'm3'],
    ]);
  });

  it.each([
    ['groq', 'https://api.groq.com/openai/v1/chat/completions'],
    ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
  ] as const)('points %s at its own API', async (name, url) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));
    const [provider] = buildProviders({ mode: 'real', enabled: [{ name, apiKey: 'k', model: 'm' }] });
    await expect(provider?.generate('hi', options())).rejects.toMatchObject({ type: 'network' });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(url);
  });

  it('never touches the network in mock mode', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const providers = buildProviders({
      mode: 'mock',
      mocks: [
        { name: 'mock-a', latencyMs: 0, failureRate: 0 },
        { name: 'mock-b', latencyMs: 0, failureRate: 0 },
      ],
      jitterMs: 0,
      seed: 1,
    });
    expect(providers.map(({ name }) => name)).toEqual(['mock-a', 'mock-b']);
    await Promise.all(providers.map((provider) => provider.generate('hi', options())));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
