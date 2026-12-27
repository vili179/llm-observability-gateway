import { z } from 'zod';
import type { Prompt } from './benchmarkRun.ts';

const pricesSchema = z.object({
  checkedOn: z.string(),
  prices: z.record(
    z.string(),
    z.object({ inputPerMTok: z.number(), outputPerMTok: z.number(), source: z.string() }),
  ),
});

export function promptsCsv(prompts: readonly Prompt[]): string {
  return toCsv(['prompt_id', 'category'], prompts.map(({ id, category }) => [id, category]));
}

export function listPricesCsv(pricesJson: string): string {
  const { checkedOn, prices } = pricesSchema.parse(JSON.parse(pricesJson));
  const rows = Object.entries(prices).map(([key, price]) => {
    // Only the first colon separates: model ids such as "nemotron:free" contain one as well.
    const split = key.indexOf(':');
    const [provider, model] = [key.slice(0, split), key.slice(split + 1)];
    return [provider, model, price.inputPerMTok, price.outputPerMTok, checkedOn, price.source];
  });
  return toCsv(['provider', 'model', 'input_usd_per_mtok', 'output_usd_per_mtok', 'checked_on', 'source_url'], rows);
}

function toCsv(header: string[], rows: (string | number)[][]): string {
  const lines = [header, ...rows].map((cells) => cells.map(String));
  // Quoting is left out on purpose. Failing is safer than writing a file that parses differently.
  if (lines.flat().some((cell) => /[",\n\r]/.test(cell))) throw new Error('a seed value would need CSV quoting');
  return lines.map((cells) => `${cells.join(',')}\n`).join('');
}
