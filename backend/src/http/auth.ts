import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { sendError } from './errors.ts';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Constant time. Hashing gives both sides the equal length that timingSafeEqual requires. */
export function keysMatch(provided: string, expected: string): boolean {
  return timingSafeEqual(digest(provided), digest(expected));
}

export function hasApiKey(req: Request, expected: string): boolean {
  const provided = req.get('x-api-key');
  return provided !== undefined && keysMatch(provided, expected);
}

export function requireApiKey(expected: string): RequestHandler {
  return (req, res, next) => {
    if (hasApiKey(req, expected)) next();
    else sendError(res, 401, 'unauthorized', 'missing or invalid x-api-key header');
  };
}
