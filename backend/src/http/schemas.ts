import { z } from 'zod';
import type { Source } from '../types.ts';

export const MAX_PROMPT_CHARS = 8_000;

const SOURCES = ['api', 'benchmark', 'loadtest', 'demo'] as const satisfies readonly Source[];
const sourceSchema = z.enum(SOURCES).optional();

/** Strict: a misspelled option should fail loudly instead of being ignored. */
export const generateBodySchema = z.strictObject({
  prompt: z.string().trim().min(1).max(MAX_PROMPT_CHARS),
  priority: z.int().min(0).max(9).optional(),
  providers: z.array(z.string().min(1).max(100)).min(1).max(5).optional(),
});

export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
  source: sourceSchema,
});

/** Bucket sizes keep every chart at 180 points or fewer, and each divides a day evenly. */
export const STATS_WINDOWS = {
  '15m': { minutes: 15, bucketMinutes: 1 },
  '1h': { minutes: 60, bucketMinutes: 1 },
  '24h': { minutes: 24 * 60, bucketMinutes: 15 },
  '7d': { minutes: 7 * 24 * 60, bucketMinutes: 120 },
} as const;

export const statsQuerySchema = z.object({
  window: z.enum(['15m', '1h', '24h', '7d']).default('24h'),
  source: sourceSchema,
});
