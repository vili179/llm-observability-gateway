import { once } from 'node:events';
import { ConfigError, loadConfig, loadPrices } from './config.ts';
import type { Config } from './config.ts';
import { LlmService } from './core/llmService.ts';
import { RequestQueue } from './core/requestQueue.ts';
import { createApp } from './http/app.ts';
import { buildProviders } from './providers/build.ts';
import { connectMongoStore } from './store/connect.ts';
import type { StoreConnection } from './store/connect.ts';
import { connectCoordination } from './shared/coordination.ts';
import { InMemoryRequestStore } from './store/requestStore.ts';
import { startTelemetry } from './telemetry/otlp.ts';

const SHUTDOWN_GRACE_MS = 5_000;

async function connectStore(mongo: Config['mongo']): Promise<StoreConnection> {
  if (mongo) return connectMongoStore(mongo);
  console.warn('MONGODB_URI is not set: requests are kept in memory and lost on restart');
  return { store: new InMemoryRequestStore(), close: async () => {} };
}

/** The composition root: the only place that reads the environment and wires real parts together. */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const prices = await loadPrices(config.pricesFile);
  const providers = buildProviders(config.providers);
  const { store, close: closeStore } = await connectStore(config.mongo);
  const coordination = await connectCoordination(config);
  const telemetry = config.otlpEndpoint === null ? null : startTelemetry(config.otlpEndpoint);
  const queue = new RequestQueue({ ...config.queue, startLimit: coordination.startLimit });
  const service = new LlmService({
    providers,
    queue,
    store,
    prices,
    createBreaker: coordination.createBreaker,
    attemptTimeoutMs: config.attemptTimeoutMs,
    maxOutputTokens: config.maxOutputTokens,
    onRecord: telemetry?.observe,
  });
  const app = createApp({
    service,
    store,
    coordinationStatus: coordination.status,
    apiKey: config.apiKey,
    adminApiKey: config.adminApiKey,
    corsOrigins: config.corsOrigins,
  });

  const server = app.listen(config.port);
  await once(server, 'listening');
  const names = providers.map((provider) => provider.name).join(' > ');
  console.log(`listening on port ${config.port} (${config.providers.mode} providers: ${names})`);

  const shutDown = async (signal: NodeJS.Signals) => {
    console.log(`${signal} received, finishing requests in progress`);
    // Long enough for a request that has just started and has to try every provider.
    const deadlineMs = config.attemptTimeoutMs * providers.length + SHUTDOWN_GRACE_MS;
    setTimeout(() => {
      console.error('shutdown took too long, exiting');
      process.exit(1);
    }, deadlineMs).unref();

    // The queue goes first: its waiting requests get a 503 now instead of delaying the close.
    queue.stop();
    const closed = once(server, 'close');
    server.close();
    await closed;
    // Last, because requests in progress still have to be saved.
    await closeStore();
    coordination.close();
    await telemetry?.close();
    console.log('shut down cleanly');
  };

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      shutDown(signal).catch((err: unknown) => {
        console.error('shutdown failed', err);
        process.exit(1);
      });
    });
  }
}

main().catch((err: unknown) => {
  // A configuration mistake needs its message, not a stack trace.
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
});
