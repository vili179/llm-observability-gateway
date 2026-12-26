import type { TokenUsage } from '../types.ts';

/** List price in USD per million tokens. */
export interface Price {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** Keyed by priceKey(), because the same model can cost different amounts at different providers. */
export type PriceTable = Record<string, Price>;

export function priceKey(provider: string, model: string): string {
  return `${provider}:${model}`;
}

/**
 * Estimated cost at list price, not what was billed: free tiers and discounts are ignored.
 * Null when usage or price is unknown, because 0 would read as "free".
 */
export function costUsd(usage: TokenUsage | null, price: Price | undefined): number | null {
  if (!usage || !price) return null;
  return (usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1_000_000;
}
