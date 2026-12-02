import type { RequestHandler } from 'express';
import { malformed } from './api-error.js';

/**
 * Baseline response headers for API resources (financial data must not be cached
 * or sniffed; no referrer leakage).
 */
export const apiSecurityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  next();
};

/** Requests with a body must be JSON (415-style failures are reported as 400 MALFORMED_REQUEST). */
export const requireJsonBody: RequestHandler = (req, _res, next) => {
  const hasBody =
    (req.get('content-length') !== undefined && req.get('content-length') !== '0') ||
    req.get('transfer-encoding') !== undefined;
  if (hasBody && !req.is('application/json')) {
    next(malformed('Content-Type must be application/json'));
    return;
  }
  next();
};

/**
 * CORS allowlist (SR-X01). Exact origin match only; bearer tokens, not cookies, so no
 * credentials mode. Unknown origins get no CORS headers (the browser blocks them).
 */
export function corsAllowlist(origins: readonly string[]): RequestHandler {
  const allowed = new Set(origins);
  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin !== undefined && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Retry-After');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, Idempotency-Key, X-Request-Id',
        );
        res.setHeader('Access-Control-Max-Age', '600');
        res.status(204).end();
        return;
      }
    } else if (req.method === 'OPTIONS' && origin !== undefined) {
      res.status(204).end();
      return;
    }
    next();
  };
}
