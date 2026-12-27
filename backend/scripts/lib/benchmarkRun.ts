import { z } from 'zod';
import type { LlmService } from '../../src/core/llmService.ts';
import { listAll } from '../../src/store/requestStore.ts';
import type { RequestStore } from '../../src/store/requestStore.ts';
import type { RequestRecord } from '../../src/types.ts';

const promptsSchema = z
  .array(
    z.strictObject({
      id: z.string().min(1),
      category: z.enum(['factual', 'summarize', 'classify', 'extract', 'reason']),
      text: z.string().min(1),
    }),
  )
  .min(1)
  // Resuming matches on the id, so a duplicate would silently never be sent.
  .refine((prompts) => new Set(prompts.map(({ id }) => id)).size === prompts.length, 'prompt ids must be unique');

export type Prompt = z.infer<typeof promptsSchema>[number];

export function parsePrompts(json: string): Prompt[] {
  return promptsSchema.parse(JSON.parse(json));
}

const MAX_CONSECUTIVE_RATE_LIMITS = 2;

export type Decision = 'call' | 'already_recorded' | 'quota_exhausted';

/**
 * Decides from stored records alone, so a resumed run behaves as if it had never stopped.
 * The price: a provider that hit its quota stays stopped for this run id, even after a restart.
 *
 * @param history the records of this run, oldest first
 */
export function decide(history: readonly RequestRecord[], promptId: string, provider: string): Decision {
  const results = history.filter((record) => record.attempts[0]?.provider === provider);
  if (results.some((record) => record.promptId === promptId)) return 'already_recorded';

  const latest = results.slice(-MAX_CONSECUTIVE_RATE_LIMITS);
  const quotaExhausted =
    latest.length === MAX_CONSECUTIVE_RATE_LIMITS &&
    latest.every((record) => record.attempts[0]?.errorType === 'rate_limited');
  return quotaExhausted ? 'quota_exhausted' : 'call';
}

export interface BenchmarkDeps {
  service: LlmService;
  store: RequestStore;
  prompts: readonly Prompt[];
  runId: string;
  /** Wait between prompts, to stay under per-minute limits. */
  intervalMs: number;
  sleep: (ms: number) => Promise<unknown>;
  log: (line: string) => void;
}

/**
 * Sends every prompt to every provider and returns all records of the run, oldest first.
 *
 * Calls run one at a time, so no call's latency includes contention with another one.
 * Not safe to run twice at once with the same run id: both processes would send the same prompts.
 */
export async function runBenchmark(deps: BenchmarkDeps): Promise<RequestRecord[]> {
  const { service, store, prompts, runId, intervalMs, sleep, log } = deps;
  const providers = (await service.providerStates()).map(({ name }) => name);
  const history: RequestRecord[] = (await listAll(store, 'benchmark'))
    .filter((record) => record.runId === runId)
    .reverse();
  if (history.length > 0) log(`resuming run ${runId}: ${history.length} results already stored`);

  let isFirstCall = true;
  for (const [index, prompt] of prompts.entries()) {
    const due = providers.filter((provider) => decide(history, prompt.id, provider) === 'call');
    if (due.length === 0) continue;
    if (!isFirstCall) await sleep(intervalMs);
    isFirstCall = false;

    for (const provider of due) {
      const { record, persisted } = await service.generate({
        prompt: prompt.text,
        // Exactly one provider: failover would replace the failure we want to measure.
        providers: [provider],
        source: 'benchmark',
        runId,
        promptId: prompt.id,
      });
      // Going on would spend quota on results that the summary could never include.
      if (!persisted) throw new Error(`the result of ${prompt.id} on ${provider} was not stored; stopping`);
      // Failures are recorded and never retried: the failure is the data point.
      history.push(record);
      log(`[${index + 1}/${prompts.length}] ${prompt.id} ${provider} ${describeResult(record)}`);
    }
  }

  for (const provider of providers) {
    const missing = prompts.filter(({ id }) => decide(history, id, provider) === 'quota_exhausted').length;
    if (missing > 0) log(`${provider}: stopped after repeated rate limits, ${missing} prompts were never sent`);
  }
  return history;
}

function describeResult({ attempts: [attempt] }: RequestRecord): string {
  if (!attempt) return 'no attempt';
  const outcome = attempt.errorType ?? 'ok';
  return `${outcome} (HTTP ${attempt.httpStatus ?? 'none'}) ${attempt.latencyMs} ms`;
}
