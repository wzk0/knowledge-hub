/**
 * HTTP helpers and middleware shared by all routes.
 *
 * Security posture: same-origin by default (CORS only when configured), strict
 * security headers, per-IP token buckets, request ids in logs, and errors that
 * never leak filesystem paths or credential values.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Logger } from '../core/logger.ts';
import type { ApiConfig, SecurityConfig } from '../config/schema.ts';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, details?: unknown): HttpError {
  return new HttpError(400, 'BAD_REQUEST', message, details);
}

export function notFound(message = 'not found'): HttpError {
  return new HttpError(404, 'NOT_FOUND', message);
}

export function forbidden(message = 'forbidden'): HttpError {
  return new HttpError(403, 'FORBIDDEN', message);
}

export function tooManyRequests(message = 'too many requests'): HttpError {
  return new HttpError(429, 'RATE_LIMITED', message);
}

export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

export interface Bucket {
  tokens: number;
  updatedAt: number;
}

export function createRateLimiter(getConfig: () => ApiConfig, logger: Logger): RequestHandler {
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();

  return (req, res, next) => {
    const api = getConfig();
    if (!api.rate_limit.enabled) return next();
    const now = Date.now();
    const isAgent = req.path.startsWith('/agent');
    const max = isAgent ? api.rate_limit.agent_max : api.rate_limit.max;
    const windowMs = api.rate_limit.window;
    const key = `${clientIp(req)}:${isAgent ? 'a' : 'g'}`;
    const bucket = buckets.get(key) ?? { tokens: max, updatedAt: now };
    const refill = ((now - bucket.updatedAt) / windowMs) * max;
    bucket.tokens = Math.min(max, bucket.tokens + refill);
    bucket.updatedAt = now;
    if (bucket.tokens < 1) {
      const retryAfter = Math.max(1, Math.ceil((1 - bucket.tokens) * (windowMs / max) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      buckets.set(key, bucket);
      logger.debug('rate limited', { ip: key, path: req.path });
      return next(tooManyRequests());
    }
    bucket.tokens -= 1;
    buckets.set(key, bucket);

    if (now - lastSweep > 60_000) {
      lastSweep = now;
      for (const [k, b] of buckets) {
        if (now - b.updatedAt > windowMs * 4) buckets.delete(k);
      }
    }
    next();
  };
}

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function securityHeaders(security: SecurityConfig): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('Content-Security-Policy', security.headers.csp);
    res.setHeader('X-Content-Type-Options', security.headers.nosniff ? 'nosniff' : 'nosniff');
    res.setHeader('X-Frame-Options', security.headers.frame_options);
    res.setHeader('Referrer-Policy', security.headers.referrer_policy);
    res.setHeader('Permissions-Policy', security.headers.permissions_policy);
    if (security.headers.hsts) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    next();
  };
}

export function corsHandler(origins: string[]): RequestHandler {
  const allowed = new Set(origins);
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  };
}

export function requestLogger(logger: Logger, enabled: boolean): RequestHandler {
  return (req, res, next) => {
    if (!enabled) return next();
    const started = Date.now();
    const id = Math.random().toString(36).slice(2, 10);
    res.setHeader('X-Request-Id', id);
    res.on('finish', () => {
      // Query strings are intentionally not logged: they contain user questions.
      logger.info('http', {
        id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Date.now() - started,
      });
    });
    next();
  };
}

export function errorHandler(logger: Logger): (err: unknown, req: Request, res: Response, next: NextFunction) => void {
  return (err, req, res, _next) => {
    const isHttp = err instanceof HttpError;
    const status = isHttp ? err.status : 500;
    const code = isHttp ? err.code : 'INTERNAL_ERROR';
    const message = isHttp ? err.message : '服务器内部错误';
    if (status >= 500) {
      logger.error('request failed', {
        path: req.path,
        method: req.method,
        error: (err as Error)?.message,
        stack: (err as Error)?.stack?.split('\n').slice(0, 4).join(' | '),
      });
    } else {
      logger.debug('request rejected', { path: req.path, status, code, message });
    }
    if (res.headersSent) return;
    res.status(status).json({ error: { code, message, details: isHttp ? err.details : undefined } });
  };
}

export function jsonResult<T>(res: Response, data: T, status = 200): void {
  res.status(status).json(data);
}

/** Minimal ETag support: returns true when the client already has this version. */
export function matchesEtag(req: Request, etag: string): boolean {
  const header = req.headers['if-none-match'];
  if (!header) return false;
  return header
    .split(',')
    .map((v) => v.trim())
    .includes(etag);
}

export function parseIntParam(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function stringParam(value: unknown, maxLength = 200): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}
