import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { PriceTable } from './core/pricing.ts';

/** Lists every problem at once. Messages name variables but never their values, which may be secrets. */
export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`invalid configuration\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

const REAL_PROVIDERS = ['groq', 'gemini', 'openrouter'] as const;
export type RealProviderName = (typeof REAL_PROVIDERS)[number];

const splitList = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean);
const integer = (min: number, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max);

/**
 * One hour. Node fires a timer longer than about 24.8 days at once, so every attempt would time out
 * immediately. The shutdown deadline is a multiple of this value and has to stay below that too.
 */
const MAX_ATTEMPT_TIMEOUT_MS = 3_600_000;

const secret = z
  .string()
  .min(16, 'must have at least 16 characters')
  .refine((value) => !value.startsWith('replace-with'), 'is still the placeholder from .env.example');

/**
 * A provider key is sent as an HTTP header, which cannot hold a line break or non-ASCII text.
 * Checked here because fetch would fail on every call, with an error that quotes the key.
 */
const providerKey = z
  .string()
  .trim()
  .regex(/^[\x21-\x7e]+$/, 'must be printable ASCII without spaces or line breaks')
  .optional();

const isOrigin = (value: string) => URL.canParse(value) && new URL(value).origin === value;

const isRedisUrl = (value: string) => URL.canParse(value) && ['redis:', 'rediss:'].includes(new URL(value).protocol);

const isHttpUrl = (value: string) => URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol);

const mockProviderSchema = z
  .string()
  .regex(/^[^:]+:\d+:\d+(\.\d+)?$/, 'must look like name:latencyMs:failureRate')
  .transform((value) => {
    const [name = '', latencyMs, failureRate] = value.split(':');
    return { name, latencyMs: Number(latencyMs), failureRate: Number(failureRate) };
  })
  .refine(({ failureRate }) => failureRate <= 1, 'failureRate must be between 0 and 1');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: integer(0, 65_535).default(8888),
    MONGODB_URI: z.string().optional(),
    MONGODB_DB: z.string().default('llm_observability'),
    REDIS_URL: z.string().refine(isRedisUrl, 'must be a redis:// or rediss:// URL').optional(),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().refine(isHttpUrl, 'must be an http:// or https:// URL').optional(),
    API_KEY: secret,
    ADMIN_API_KEY: secret,
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform(splitList)
      .pipe(z.array(z.string().refine(isOrigin, 'must be an origin such as https://app.example.com, without a path'))),

    // No default: guessing "mock" in production would serve fake answers without anyone noticing.
    PROVIDER_MODE: z.enum(['real', 'mock']),
    PROVIDER_ORDER: z
      .string()
      .default(REAL_PROVIDERS.join(','))
      .transform(splitList)
      .pipe(z.array(z.enum(REAL_PROVIDERS)).min(1))
      .refine((names) => new Set(names).size === names.length, 'must not repeat a provider'),
    GROQ_API_KEY: providerKey,
    GROQ_MODEL: z.string().optional(),
    GEMINI_API_KEY: providerKey,
    GEMINI_MODEL: z.string().optional(),
    OPENROUTER_API_KEY: providerKey,
    OPENROUTER_MODEL: z.string().optional(),

    MOCK_PROVIDERS: z
      .string()
      .default('mock-a:50:0,mock-b:50:0,mock-c:50:0')
      .transform(splitList)
      .pipe(z.array(mockProviderSchema).min(1)),
    MOCK_JITTER_MS: integer(0).default(20),
    MOCK_SEED: integer(0).default(42),

    PRICES_FILE: z.string().default('config/prices.json'),
    ATTEMPT_TIMEOUT_MS: integer(1, MAX_ATTEMPT_TIMEOUT_MS).default(15_000),
    MAX_OUTPUT_TOKENS: integer(1).default(512),
    QUEUE_MAX_CONCURRENT: integer(1).default(4),
    QUEUE_MAX_PER_MINUTE: integer(1).default(50),
    QUEUE_MAX_QUEUED: integer(0).default(100),
    BREAKER_FAILURE_THRESHOLD: integer(1).default(3),
    BREAKER_COOLDOWN_MS: integer(0).default(30_000),
  })
  .superRefine((env, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });

    if (env.ADMIN_API_KEY === env.API_KEY) problem('ADMIN_API_KEY', 'must differ from API_KEY');
    if (env.NODE_ENV === 'production' && !env.MONGODB_URI) {
      problem('MONGODB_URI', 'is required in production, where the in-memory store would lose data');
    }
    const credentials = providerCredentials(env);
    for (const name of REAL_PROVIDERS) {
      const { apiKey, model } = credentials[name];
      if (apiKey && !model) problem(`${name.toUpperCase()}_MODEL`, 'is required when its API key is set');
    }
    if (env.PROVIDER_MODE === 'real' && !env.PROVIDER_ORDER.some((name) => credentials[name].apiKey)) {
      problem('PROVIDER_MODE', 'is real, but no provider in PROVIDER_ORDER has an API key');
    }
  });

interface Credentials {
  apiKey: string | undefined;
  model: string | undefined;
}

type ProviderEnv = Partial<
  Record<'GROQ_API_KEY' | 'GROQ_MODEL' | 'GEMINI_API_KEY' | 'GEMINI_MODEL' | 'OPENROUTER_API_KEY' | 'OPENROUTER_MODEL', string | undefined>
>;

function providerCredentials(env: ProviderEnv): Record<RealProviderName, Credentials> {
  return {
    groq: { apiKey: env.GROQ_API_KEY, model: env.GROQ_MODEL },
    gemini: { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL },
    openrouter: { apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL },
  };
}

export type ProvidersConfig =
  | { mode: 'real'; enabled: { name: RealProviderName; apiKey: string; model: string }[] }
  | {
      mode: 'mock';
      mocks: { name: string; latencyMs: number; failureRate: number }[];
      jitterMs: number;
      seed: number;
    };

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  /** Null means the in-memory store, which only non-production environments may use. */
  mongo: { uri: string; dbName: string } | null;
  /** Null means that breakers and the rate window belong to this instance alone. */
  redisUrl: string | null;
  /** Null means that no traces or metrics are exported. */
  otlpEndpoint: string | null;
  apiKey: string;
  adminApiKey: string;
  corsOrigins: string[];
  providers: ProvidersConfig;
  pricesFile: string;
  attemptTimeoutMs: number;
  maxOutputTokens: number;
  queue: { maxConcurrent: number; maxPerWindow: number; windowMs: number; maxQueued: number };
  breaker: { failureThreshold: number; cooldownMs: number };
}

/** Called once at startup. The rest of the code receives values and never reads process.env. */
export function loadConfig(source: Record<string, string | undefined>): Config {
  // `KEY=` in an env file means "not set", but arrives as an empty string.
  const present = Object.fromEntries(Object.entries(source).filter(([, value]) => value?.trim()));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map(describeIssue));
  }

  const env = parsed.data;
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    mongo: env.MONGODB_URI ? { uri: env.MONGODB_URI, dbName: env.MONGODB_DB } : null,
    redisUrl: env.REDIS_URL ?? null,
    otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT ?? null,
    apiKey: env.API_KEY,
    adminApiKey: env.ADMIN_API_KEY,
    corsOrigins: env.CORS_ORIGINS,
    providers:
      env.PROVIDER_MODE === 'mock'
        ? { mode: 'mock', mocks: env.MOCK_PROVIDERS, jitterMs: env.MOCK_JITTER_MS, seed: env.MOCK_SEED }
        : { mode: 'real', enabled: enabledProviders(env, env.PROVIDER_ORDER) },
    pricesFile: env.PRICES_FILE,
    attemptTimeoutMs: env.ATTEMPT_TIMEOUT_MS,
    maxOutputTokens: env.MAX_OUTPUT_TOKENS,
    queue: {
      maxConcurrent: env.QUEUE_MAX_CONCURRENT,
      maxPerWindow: env.QUEUE_MAX_PER_MINUTE,
      windowMs: 60_000,
      maxQueued: env.QUEUE_MAX_QUEUED,
    },
    breaker: { failureThreshold: env.BREAKER_FAILURE_THRESHOLD, cooldownMs: env.BREAKER_COOLDOWN_MS },
  };
}

/** Paths look like ['CORS_ORIGINS', 1] for the second entry of a comma-separated variable. */
function describeIssue({ path: [variable, index], message }: z.core.$ZodIssue): string {
  const entry = typeof index === 'number' ? `entry ${index + 1} ` : '';
  return `${String(variable)}: ${entry}${message}`;
}

function enabledProviders(env: ProviderEnv, order: RealProviderName[]) {
  const credentials = providerCredentials(env);
  return order.flatMap((name) => {
    const { apiKey, model } = credentials[name];
    return apiKey && model ? [{ name, apiKey, model }] : [];
  });
}

const pricesFileSchema = z.object({
  prices: z.record(
    z.string(),
    z.object({ inputPerMTok: z.number().nonnegative(), outputPerMTok: z.number().nonnegative() }),
  ),
});

/** A missing file means unknown prices, reported as null. A broken file is a mistake, so it throws. */
export async function loadPrices(path: string): Promise<PriceTable> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return {};
    throw err;
  }
  try {
    return pricesFileSchema.parse(JSON.parse(text)).prices;
  } catch {
    throw new ConfigError([`PRICES_FILE: ${path} is not a valid price list`]);
  }
}
