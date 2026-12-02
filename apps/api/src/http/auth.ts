import type { RequestHandler, Response } from 'express';
import { ApiError } from './api-error.js';

/** What a verified access token proves (IMP-06; SR-01.2). */
export interface VerifiedIdentity {
  /** Identity-provider subject (Supabase user id). */
  readonly subject: string;
  readonly email: string | null;
  /** Authenticator assurance level: aal2 = second factor verified in this session. */
  readonly aal: 'aal1' | 'aal2';
  /** Time of the most recent authentication (password or MFA) in this session. */
  readonly authenticatedAt: Date;
}

/** The authenticated, authorised caller, loaded from our database on every request. */
export interface Principal {
  readonly userId: string;
  readonly permissions: ReadonlySet<string>;
  readonly role?: string;
  readonly email?: string;
  readonly displayName?: string;
  readonly authzVersion?: number;
  readonly identity?: VerifiedIdentity;
}

/**
 * Verifies an access token. Returns null for any invalid, expired, forged or
 * wrong-audience token; throws only when verification itself is unavailable.
 */
export type TokenVerifier = (token: string) => Promise<VerifiedIdentity | null>;

/** Loads the ACTIVE internal user for an identity; null if unknown or deactivated. */
export type PrincipalLoader = (identity: VerifiedIdentity) => Promise<Principal | null>;

/** Single-step authenticator (token → principal); used by tests and simple setups. */
export type Authenticator = (token: string) => Promise<Principal | null>;

export interface AuthOptions {
  readonly authenticator?: Authenticator;
  readonly verifyToken?: TokenVerifier;
  readonly loadPrincipal?: PrincipalLoader;
  /** Paths that accept a verified identity without an internal user (invitation acceptance). */
  readonly allowUnprovisioned?: (path: string) => boolean;
  /** Paths reachable before MFA so the client can learn MFA is required (e.g. /me). */
  readonly mfaExempt?: (path: string) => boolean;
  /** Roles that must present an aal2 session (D03 #5). */
  readonly mfaRoles?: readonly string[];
}

export function principalOf(res: Response): Principal {
  const principal = res.locals.principal as Principal | undefined;
  if (principal === undefined) throw new ApiError('AUTH_REQUIRED');
  return principal;
}

export function identityOf(res: Response): VerifiedIdentity {
  const identity = res.locals.identity as VerifiedIdentity | undefined;
  if (identity === undefined) throw new ApiError('AUTH_REQUIRED');
  return identity;
}

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;
const unavailable = () => new ApiError('UNAVAILABLE', { retryAfterSeconds: 5 });

/**
 * Authentication gate for /api/v1 (TR-12; SR-01.2). **Fails closed**: without a
 * configured verifier every protected request is 401. Responses never reveal whether a
 * token was missing, expired, forged or belongs to a deactivated or unknown user, nor
 * whether the requested resource exists.
 */
export function requireAuth(options: AuthOptions | Authenticator | undefined): RequestHandler {
  const opts: AuthOptions =
    typeof options === 'function' ? { authenticator: options } : (options ?? {});
  return (req, res, next) => {
    const token = BEARER.exec(req.get('authorization') ?? '')?.[1];
    if (token === undefined) {
      next(new ApiError('AUTH_REQUIRED'));
      return;
    }
    const run = async (): Promise<void> => {
      if (opts.verifyToken !== undefined && opts.loadPrincipal !== undefined) {
        let identity: VerifiedIdentity | null;
        try {
          identity = await opts.verifyToken(token);
        } catch {
          throw unavailable(); // verifier outage is not the caller's fault
        }
        if (identity === null) throw new ApiError('AUTH_REQUIRED');
        res.locals.identity = identity;
        let principal: Principal | null;
        try {
          principal = await opts.loadPrincipal(identity);
        } catch {
          throw unavailable();
        }
        if (principal === null) {
          if (opts.allowUnprovisioned?.(req.path) === true) return;
          throw new ApiError('AUTH_REQUIRED'); // unknown or deactivated: same answer
        }
        if (
          principal.role !== undefined &&
          (opts.mfaRoles ?? []).includes(principal.role) &&
          identity.aal !== 'aal2' &&
          opts.mfaExempt?.(req.path) !== true
        ) {
          throw new ApiError('MFA_REQUIRED');
        }
        res.locals.principal = principal;
        return;
      }
      if (opts.authenticator !== undefined) {
        let principal: Principal | null;
        try {
          principal = await opts.authenticator(token);
        } catch {
          throw unavailable();
        }
        if (principal === null) throw new ApiError('AUTH_REQUIRED');
        res.locals.principal = principal;
        return;
      }
      throw new ApiError('AUTH_REQUIRED');
    };
    run().then(
      () => {
        next();
      },
      (error: unknown) => {
        next(error);
      },
    );
  };
}

/** Authorization gate: 403 unless the principal holds the permission (server-side; TR-12). */
export function requirePermission(
  permission: string,
  onDenied?: (res: Response, permission: string) => void,
): RequestHandler {
  return (_req, res, next) => {
    const principal = principalOf(res);
    if (!principal.permissions.has(permission)) {
      onDenied?.(res, permission);
      next(new ApiError('FORBIDDEN'));
      return;
    }
    next();
  };
}

/**
 * Risky actions need a recent sign-in (D03 #9: within 60 minutes). The client re-enters
 * credentials (and MFA) and retries.
 */
export function requireRecentAuth(
  maxAgeMinutes: number,
  now: () => Date = () => new Date(),
): RequestHandler {
  return (_req, res, next) => {
    const identity = principalOf(res).identity;
    const ageMs =
      identity === undefined ? Infinity : now().getTime() - identity.authenticatedAt.getTime();
    if (ageMs > maxAgeMinutes * 60_000) {
      next(new ApiError('REAUTHENTICATION_REQUIRED'));
      return;
    }
    next();
  };
}
