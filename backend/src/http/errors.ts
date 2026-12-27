import type { ErrorRequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { UnknownProviderError } from '../core/llmService.ts';
import { QueueFullError, QueueStoppedError } from '../core/requestQueue.ts';
import { InvalidCursorError } from '../store/requestStore.ts';

export type Log = (message: string, err: unknown) => void;

const QUEUE_FULL_RETRY_SECONDS = 5;

/** The only place that writes an error body, so every error has the same shape. */
export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details: { requestId?: string } = {},
): void {
  res.status(status).json({ error: { code, message, ...details } });
}

/** Maps thrown errors to responses. Anything unrecognised is logged and hidden from the caller. */
export function errorHandler(log: Log): ErrorRequestHandler {
  // Express recognises error handlers by their four parameters.
  return (err: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof ZodError) {
      const details = err.issues.map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message));
      sendError(res, 400, 'invalid_request', details.join('; '));
      return;
    }
    if (err instanceof UnknownProviderError || err instanceof InvalidCursorError) {
      sendError(res, 400, 'invalid_request', err.message);
      return;
    }
    if (err instanceof QueueFullError) {
      res.set('Retry-After', String(QUEUE_FULL_RETRY_SECONDS));
      sendError(res, 503, 'queue_full', 'too many requests are waiting, retry later');
      return;
    }
    if (err instanceof QueueStoppedError) {
      sendError(res, 503, 'shutting_down', 'the server is shutting down');
      return;
    }

    const status = clientErrorStatus(err);
    if (status === 413) {
      sendError(res, 413, 'payload_too_large', 'request body is too large');
    } else if (status !== null) {
      sendError(res, status, 'invalid_request', 'malformed request');
    } else {
      log('unhandled error', err);
      sendError(res, 500, 'internal_error', 'internal error');
    }
  };
}

/** Express and its body parser attach a 4xx status to errors the client caused, e.g. broken JSON. */
function clientErrorStatus(err: unknown): number | null {
  if (!(err instanceof Error) || !('status' in err) || typeof err.status !== 'number') return null;
  return err.status >= 400 && err.status < 500 ? err.status : null;
}
