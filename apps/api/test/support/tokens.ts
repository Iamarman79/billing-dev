import { randomUUID } from 'node:crypto';
import {
  type JWK,
  type JWTVerifyGetKey,
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
} from 'jose';

/** A fake Supabase issuer for tests: real ES256 signatures, local JWKS. */
export const TEST_SUPABASE_URL = 'https://testproject000000000.supabase.co';
export const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;

export interface TestIssuer {
  readonly keySet: JWTVerifyGetKey;
  mint(claims?: TokenClaims): Promise<string>;
}

export interface TokenClaims {
  sub?: string;
  email?: string;
  aal?: 'aal1' | 'aal2';
  /** Seconds since the last authentication event. */
  authAgeSeconds?: number;
  expiresInSeconds?: number;
  issuer?: string;
  audience?: string;
  role?: string;
  isAnonymous?: boolean;
}

export async function createTestIssuer(): Promise<TestIssuer> {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' };
  const keySet = createLocalJWKSet({ keys: [jwk] });
  return {
    keySet,
    async mint(c = {}) {
      const now = Math.floor(Date.now() / 1000);
      const authAt = now - (c.authAgeSeconds ?? 60);
      return new SignJWT({
        email: c.email ?? 'someone@example.test',
        role: c.role ?? 'authenticated',
        aal: c.aal ?? 'aal1',
        amr: [{ method: 'password', timestamp: authAt }],
        session_id: randomUUID(),
        is_anonymous: c.isAnonymous ?? false,
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
        .setSubject(c.sub ?? randomUUID())
        .setIssuer(c.issuer ?? TEST_ISSUER)
        .setAudience(c.audience ?? 'authenticated')
        .setIssuedAt(now)
        .setExpirationTime(now + (c.expiresInSeconds ?? 3600))
        .sign(privateKey);
    },
  };
}
