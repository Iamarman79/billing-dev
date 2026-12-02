import { type JWTPayload, type JWTVerifyGetKey, createRemoteJWKSet, errors, jwtVerify } from 'jose';
import type { TokenVerifier, VerifiedIdentity } from '../http/auth.js';

/** Supabase Auth issuer for a project URL, e.g. https://ref.supabase.co/auth/v1. */
export function supabaseIssuer(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** jose errors that mean "this token is not acceptable" (→ 401), not "cannot verify". */
const INVALID_TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
];

function latestAuthentication(payload: JWTPayload): Date {
  // Supabase lists authentication events as `amr: [{ method, timestamp }]` (seconds).
  // Use the newest; fall back to the token's issue time.
  const stamps: number[] = [];
  if (Array.isArray(payload.amr)) {
    for (const entry of payload.amr as unknown[]) {
      const ts =
        typeof entry === 'object' && entry !== null && 'timestamp' in entry
          ? entry.timestamp
          : undefined;
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) stamps.push(ts);
    }
  }
  const seconds = stamps.length > 0 ? Math.max(...stamps) : (payload.iat ?? 0);
  return new Date(seconds * 1000);
}

/**
 * Verifies Supabase access tokens (IMP-06; TR-12; SR-01.2): asymmetric ES256 signature
 * against the project's published JWKS, exact issuer, audience `authenticated`, expiry
 * (30 s clock tolerance), a UUID subject, and not anonymous. HS256 (shared-secret)
 * tokens and `alg: none` are rejected.
 */
export function createSupabaseTokenVerifier(options: {
  supabaseUrl: string;
  /** Test hook: a local key set instead of fetching the JWKS. */
  keySet?: JWTVerifyGetKey;
}): TokenVerifier {
  const issuer = supabaseIssuer(options.supabaseUrl);
  const keys =
    options.keySet ??
    createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
      timeoutDuration: 3_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });

  return async (token): Promise<VerifiedIdentity | null> => {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, keys, {
        issuer,
        audience: 'authenticated',
        algorithms: ['ES256'],
        clockTolerance: 30,
        requiredClaims: ['sub', 'exp', 'iat'],
      }));
    } catch (error) {
      if (INVALID_TOKEN_ERRORS.some((E) => error instanceof E)) return null;
      throw error; // JWKS unreachable/timeout: verification unavailable
    }
    if (typeof payload.sub !== 'string' || !UUID.test(payload.sub)) return null;
    if (payload.role !== 'authenticated' || payload.is_anonymous === true) return null;
    const email =
      typeof payload.email === 'string' && payload.email !== ''
        ? payload.email.toLowerCase()
        : null;
    return {
      subject: payload.sub.toLowerCase(),
      email,
      aal: payload.aal === 'aal2' ? 'aal2' : 'aal1',
      authenticatedAt: latestAuthentication(payload),
    };
  };
}
