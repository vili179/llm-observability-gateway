import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig, loadPrices } from '../src/config.ts';
import { InMemoryCircuitBreaker } from '../src/core/circuitBreaker.ts';
import { LlmService } from '../src/core/llmService.ts';
import { RequestQueue } from '../src/core/requestQueue.ts';
import { buildProviders } from '../src/providers/build.ts';
import { connectMongoStore } from '../src/store/connect.ts';
import { InMemoryRequestStore, listAll } from '../src/store/requestStore.ts';
import { parsePrompts, runBenchmark } from './lib/benchmarkRun.ts';
import { renderSummary } from './lib/benchmarkSummary.ts';

const USAGE = `Usage:
  npm run benchmark -- --run <id> [options]     send the prompts and print the summary of that run
  npm run benchmark -- --summary [--run <id>]   print the summary of stored runs, without any call

Options:
  --dry-run            keep results in memory only; required for mock providers
  --prompts <file>     default: benchmark/prompts.json
  --interval-ms <ms>   wait between prompts, default: 13000
  --limit <n>          send only the first n prompts`;

/** A mistake on the command line. It needs its message, not a stack trace. */
class UsageError extends Error {}

function parseOptions() {
  const { values } = parseArgs({
    options: {
      run: { type: 'string' },
      summary: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      prompts: { type: 'string', default: 'benchmark/prompts.json' },
      'interval-ms': { type: 'string', default: '13000' },
      limit: { type: 'string' },
    },
  });
  const options = {
    runId: values.run,
    summary: values.summary,
    dryRun: values['dry-run'],
    promptsFile: values.prompts,
    intervalMs: wholeNumber('--interval-ms', values['interval-ms'], 0),
    limit: values.limit === undefined ? undefined : wholeNumber('--limit', values.limit, 1),
  };
  if (options.summary && options.dryRun) throw new UsageError('--summary reads stored runs, and --dry-run stores none');
  if (!options.summary && !options.runId) throw new UsageError('--run is required');
  return options;
}

function wholeNumber(option: string, value: string, min: number): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || parsed < min) throw new UsageError(`${option} must be a whole number of at least ${min}`);
  return parsed;
}

async function main(): Promise<void> {
  const { runId, summary, dryRun, promptsFile, intervalMs, limit } = parseOptions();
  const config = loadConfig(process.env);

  if (!dryRun && !config.mongo) throw new UsageError('MONGODB_URI is required, except with --dry-run');
  // Made-up results stored next to real ones could end up in the published numbers.
  if (!dryRun && !summary && config.providers.mode === 'mock') {
    throw new UsageError('PROVIDER_MODE is mock: set it to real, or add --dry-run');
  }

  const { store, close } =
    dryRun || !config.mongo
      ? { store: new InMemoryRequestStore(), close: async () => {} }
      : await connectMongoStore(config.mongo);
  try {
    if (summary || !runId) {
      const records = await listAll(store, 'benchmark');
      console.log(renderSummary(runId ? records.filter((record) => record.runId === runId) : records));
      return;
    }

    const prompts = parsePrompts(await readFile(promptsFile, 'utf8')).slice(0, limit);
    const providers = buildProviders(config.providers);
    const service = new LlmService({
      providers,
      // The interval paces the run, so the queue must never add a wait of its own.
      queue: new RequestQueue({ maxConcurrent: 1, maxPerWindow: Number.MAX_SAFE_INTEGER, windowMs: 1, maxQueued: 1 }),
      store,
      prices: await loadPrices(config.pricesFile),
      // An open breaker would skip calls, and a skipped call measures nothing.
      createBreaker: () => new InMemoryCircuitBreaker({ failureThreshold: Number.POSITIVE_INFINITY, cooldownMs: 0 }),
      attemptTimeoutMs: config.attemptTimeoutMs,
      maxOutputTokens: config.maxOutputTokens,
    });

    // Printed so that a wrong model or limit is noticed before it has spent a day's quota.
    console.log(`run ${runId}: ${prompts.length} prompts, ${config.providers.mode} providers${dryRun ? ', dry run' : ''}`);
    for (const { name, model } of providers) console.log(`  ${name}: ${model}`);
    console.log(`  max output tokens: ${config.maxOutputTokens}, timeout: ${config.attemptTimeoutMs} ms`);

    const records = await runBenchmark({ service, store, prompts, runId, intervalMs, sleep, log: console.log });
    console.log(`\n${renderSummary(records)}`);
  } finally {
    await close();
  }
}

main().catch((err: unknown) => {
  if (err instanceof UsageError) console.error(`${err.message}\n\n${USAGE}`);
  else console.error(err instanceof ConfigError ? err.message : err);
  process.exitCode = 1;
});
