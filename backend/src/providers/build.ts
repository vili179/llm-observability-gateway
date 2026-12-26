import type { ProvidersConfig } from '../config.ts';
import type { Provider } from '../types.ts';
import { GeminiProvider } from './gemini.ts';
import { MockProvider } from './mock.ts';
import { OpenAiCompatibleProvider } from './openaiCompatible.ts';

const OPENAI_COMPATIBLE_BASE_URLS = {
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
} as const;

/** Returns the providers in failover order. */
export function buildProviders(config: ProvidersConfig): Provider[] {
  if (config.mode === 'mock') {
    const { mocks, jitterMs, seed } = config;
    // Each mock gets its own seed. With a shared one they would all fail at the same moments.
    return mocks.map((mock, index) => new MockProvider({ ...mock, jitterMs, seed: seed + index }));
  }

  return config.enabled.map(({ name, apiKey, model }) =>
    name === 'gemini'
      ? new GeminiProvider({ apiKey, model })
      : new OpenAiCompatibleProvider({ name, apiKey, model, baseUrl: OPENAI_COMPATIBLE_BASE_URLS[name] }),
  );
}
