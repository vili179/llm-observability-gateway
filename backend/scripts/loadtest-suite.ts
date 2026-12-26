import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { runLoad } from './lib/loadtest.ts';
import type { LoadResult } from './lib/loadtest.ts';
import { renderReport } from './lib/loadtestReport.ts';
import type { RoundResult } from './lib/loadtestReport.ts';

const CONCURRENCY = 20;
const STARTUP_TIMEOUT_MS = 10_000;
const BREAKER_OFF = { BREAKER_FAILURE_THRESHOLD: '1000000000' };
const FLAKY_FIRST = 'mock-a:50:0.3,mock-b:50:0,mock-c:50:0';

// Defaults that matter to a scenario are spelled out, so the result files describe themselves.
const SCENARIOS: Record<string, { label: string; env: Record<string, string> }> = {
  A: {
    label: 'baseline',
    env: { MOCK_PROVIDERS: 'mock-a:50:0,mock-b:50:0,mock-c:50:0', BREAKER_FAILURE_THRESHOLD: '3' },
  },
  B: { label: 'one flaky provider, no failover', env: { MOCK_PROVIDERS: 'mock-a:50:0.3', ...BREAKER_OFF } },
  C: { label: 'failover on, breaker off', env: { MOCK_PROVIDERS: FLAKY_FIRST, ...BREAKER_OFF } },
  D: { label: 'failover on, breaker on', env: { MOCK_PROVIDERS: FLAKY_FIRST, BREAKER_FAILURE_THRESHOLD: '3' } },
};

const COMMON_ENV = {
  PROVIDER_MODE: 'mock',
  MOCK_JITTER_MS: '20',
  BREAKER_COOLDOWN_MS: '30000',
  // Limits high enough never to bind: the queue is not what these scenarios compare.
  QUEUE_MAX_PER_MINUTE: '100000000',
  QUEUE_MAX_CONCURRENT: '64',
  QUEUE_MAX_QUEUED: '10000',
};

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

/** Runs one scenario on a server of its own, so no breaker state or warm-up carries over. */
async function runScenario(name: string, round: number, seconds: number, mongoUri: string): Promise<LoadResult> {
  const { label, env } = SCENARIOS[name]!;
  // A new seed per round. With one seed, every round would repeat the same failures and look too stable.
  const settings = { ...COMMON_ENV, ...env, MOCK_SEED: String(round * 100) };
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const apiKey = randomBytes(24).toString('hex');

  const server = spawn(process.execPath, ['src/server.ts'], {
    // Built from scratch: an inherited provider key or database name must not reach this server.
    env: {
      PATH: process.env['PATH'],
      ...settings,
      PORT: String(port),
      API_KEY: apiKey,
      ADMIN_API_KEY: randomBytes(24).toString('hex'),
      MONGODB_URI: mongoUri,
      MONGODB_DB: 'llm_obs_loadtest',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const exited = once(server, 'exit');
  try {
    await waitUntilReady(url, () => server.exitCode !== null);
    return await runLoad({
      url,
      apiKey,
      label: `${name}: ${label}`,
      seconds,
      concurrency: CONCURRENCY,
      serverSettings: settings,
    });
  } finally {
    server.kill('SIGTERM');
    await exited;
  }
}

async function waitUntilReady(url: string, hasExited: () => boolean): Promise<void> {
  const deadline = performance.now() + STARTUP_TIMEOUT_MS;
  while (performance.now() < deadline) {
    if (hasExited()) throw new Error('the server exited during startup');
    const ready = await fetch(`${url}/api/ready`).then((res) => res.ok, () => false);
    if (ready) return;
    await sleep(100);
  }
  throw new Error(`the server was not ready after ${STARTUP_TIMEOUT_MS} ms`);
}

/** Reads the files back, so the report can be rebuilt at any time from what is committed. */
async function readRounds(directory: string): Promise<RoundResult[]> {
  const files = (await readdir(directory)).filter((file) => /^[A-D]-\d+\.json$/.test(file));
  return Promise.all(
    files.map(async (file) => ({
      scenario: file.slice(0, 1),
      round: Number.parseInt(file.slice(2), 10),
      result: JSON.parse(await readFile(join(directory, file), 'utf8')) as LoadResult,
    })),
  );
}

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: '../docs/results/loadtest' },
    seconds: { type: 'string', default: '60' },
    rounds: { type: 'string', default: '3' },
    'report-only': { type: 'boolean', default: false },
  },
});

if (!values['report-only']) {
  const seconds = Number(values.seconds);
  const rounds = Number(values.rounds);
  if (!(seconds > 0) || !Number.isInteger(rounds) || rounds < 1) throw new Error('invalid --seconds or --rounds');
  // No default: guessing could write thousands of records to someone else's database server.
  const mongoUri = process.env['LOADTEST_MONGODB_URI'];
  if (!mongoUri) throw new Error('LOADTEST_MONGODB_URI is required, e.g. mongodb://127.0.0.1:27017');

  await mkdir(values.out, { recursive: true });
  // Whole rounds, not one scenario three times: a slow spell of the machine then hits all four.
  for (let round = 1; round <= rounds; round += 1) {
    for (const name of Object.keys(SCENARIOS)) {
      const result = await runScenario(name, round, seconds, mongoUri);
      await writeFile(join(values.out, `${name}-${round}.json`), `${JSON.stringify(result, null, 2)}\n`);
      const { requests, successRate, notPersisted, latencyMs } = result;
      console.error(`${name}-${round}: ${requests} requests, success ${successRate}, p95 ${latencyMs.p95} ms`);
      if (notPersisted > 0) throw new Error(`${notPersisted} records were not stored; the database is failing`);
    }
  }
}
console.log(renderReport(await readRounds(values.out)));
