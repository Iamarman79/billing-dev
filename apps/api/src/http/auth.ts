import type { RequestHandler, Response } from 'express';
import { ApiError } from './api-error.js';

/** The authenticated caller. IMP-06 fills this from a verified Supabase JWT + DB lookup. */
export interface Principal {
  readonly userId: string;
  readonly permissions: ReadonlySet<string>;
}

/** Verifies a bearer token; returns null for any invalid, expired or unknown token. */
export type Authenticator = (token: string) => Promise<Principal | null>;

export function principalOf(res: Response): Principal {
  const principal = res.locals.principal as Principal | undefined;
  if (principal === undefined) throw new ApiError('AUTH_REQUIRED');
  return principal;
}

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

/**
 * Authentication gate for /api/v1 (TR-12). **Fails closed**: until IMP-06 supplies a
 * real authenticator, every protected request is 401. Responses never say whether the
 * token was missing, expired or unknown, nor whether the requested resource exists.
 */
export function requireAuth(authenticator: Authenticator | undefined): RequestHandler {
  return (req, res, next) => {
    const match = BEARER.exec(req.get('authorization') ?? '');
    if (authenticator === undefined || match?.[1] === undefined) {
      next(new ApiError('AUTH_REQUIRED'));
      return;
    }
    authenticator(match[1]).then(
      (principal) => {
        if (principal === null) {
          next(new ApiError('AUTH_REQUIRED'));
          return;
        }
        res.locals.principal = principal;
        next();
      },
      () => {
        // Verifier failure (e.g. key endpoint down) is not the caller's fault.
        next(new ApiError('UNAVAILABLE', { retryAfterSeconds: 5 }));
      },
    );
  };
}

/** Authorization gate: 403 unless the principal holds the permission (server-side; TR-12). */
export function requirePermission(permission: string): RequestHandler {
  return (_req, res, next) => {
    const principal = principalOf(res);
    if (!principal.permissions.has(permission)) {
      next(new ApiError('FORBIDDEN'));
      return;
    }
    next();
  };
}
