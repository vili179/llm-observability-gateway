import cors from 'cors';
import express from 'express';
import type { Express } from 'express';
import type { LlmService } from '../core/llmService.ts';
import type { CoordinationStatus } from '../shared/coordination.ts';
import type { RequestStore, StoredRequest } from '../store/requestStore.ts';
import type { RequestRecord } from '../types.ts';
import { hasApiKey, requireApiKey } from './auth.ts';
import { errorHandler, sendError } from './errors.ts';
import type { Log } from './errors.ts';
import { STATS_WINDOWS, generateBodySchema, listQuerySchema, statsQuerySchema } from './schemas.ts';

export interface AppDeps {
  service: LlmService;
  store: RequestStore;
  coordinationStatus: () => CoordinationStatus;
  /** Allows generating, and reading prompts and responses. */
  apiKey: string;
  /** Allows deleting, and nothing else. */
  adminApiKey: string;
  corsOrigins: string[];
  log?: Log;
  now?: () => number;
}

// Fits the longest prompt even if a client escapes every character as \uXXXX (6 bytes each).
const BODY_LIMIT = '64kb';

/** Builds the app without listening, so tests can drive it without opening a fixed port. */
export function createApp(deps: AppDeps): Express {
  const { service, store, coordinationStatus, apiKey, adminApiKey, corsOrigins } = deps;
  const log: Log = deps.log ?? ((message, err) => console.error(message, err));
  const now = deps.now ?? (() => Date.now());

  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: corsOrigins }));
  app.use((_req, res, next) => {
    // The same URL returns more data with a key, so no shared cache may store it.
    res.set('Cache-Control', 'no-store');
    next();
  });

  /** Liveness: does not touch the database, whose outage a restart of this process cannot fix. */
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/ready', async (_req, res) => {
    try {
      await store.ping();
    } catch (err) {
      log('readiness check failed', err);
      sendError(res, 503, 'not_ready', 'the request store is unavailable');
      return;
    }
    res.json({ status: 'ready' });
  });

  // The key is checked before the body is parsed, so strangers cannot make us do that work.
  app.post('/api/generate', requireApiKey(apiKey), express.json({ limit: BODY_LIMIT }), async (req, res) => {
    const { record, persisted } = await service.generate(generateBodySchema.parse(req.body));
    const { requestId } = record;
    if (record.status === 'success') {
      res.json(toGenerateResponse(record, persisted));
    } else if (record.attempts.every((attempt) => attempt.status === 'skipped')) {
      sendError(res, 503, 'no_provider_available', 'every provider is cooling down after repeated failures', {
        requestId,
      });
    } else {
      sendError(res, 502, 'all_providers_failed', 'no provider returned an answer', { requestId });
    }
  });

  app.get('/api/requests', async (req, res) => {
    const { items, nextCursor } = await store.list(listQuerySchema.parse(req.query));
    const mayReadContent = hasApiKey(req, apiKey);
    res.json({ items: mayReadContent ? items : items.map(withoutContent), nextCursor });
  });

  app.delete('/api/requests', requireApiKey(adminApiKey), async (_req, res) => {
    res.json({ deleted: await store.deleteAll() });
  });

  app.get('/api/stats', async (req, res) => {
    const { window, source } = statsQuerySchema.parse(req.query);
    const { minutes, bucketMinutes } = STATS_WINDOWS[window];
    const since = new Date(now() - minutes * 60_000);
    res.json(await store.stats({ since, bucketMinutes, source }));
  });

  app.get('/api/providers', async (_req, res) => {
    const providers = await service.providerStates();
    res.json({ providers, queue: service.queueStats(), coordination: coordinationStatus() });
  });

  app.use((_req, res) => {
    sendError(res, 404, 'not_found', 'no such route');
  });
  app.use(errorHandler(log));

  return app;
}

function toGenerateResponse(record: RequestRecord, persisted: boolean) {
  const { inputTokens, outputTokens } = record;
  return {
    requestId: record.requestId,
    status: record.status,
    response: record.response,
    provider: record.finalProvider,
    model: record.finalModel,
    queueWaitMs: record.queueWaitMs,
    latencyMs: record.latencyMs,
    usage: inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens },
    costUsd: record.costUsd,
    persisted,
    attempts: record.attempts,
  };
}

/** Upstream error messages go too: a provider may quote the prompt or account details in them. */
function withoutContent({ prompt: _prompt, response: _response, attempts, ...metadata }: StoredRequest) {
  return {
    ...metadata,
    attempts: attempts.map(({ errorMessage: _errorMessage, ...attempt }) => attempt),
  };
}
