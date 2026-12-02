import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createSupabaseTokenVerifier } from '../src/identity/token-verifier.js';
import {
  TEST_ISSUER,
  TEST_SUPABASE_URL,
  type TestIssuer,
  createTestIssuer,
} from './support/tokens.js';

/** SR-01.2 / AT-01: forged, expired or wrong tokens never authenticate. */
describe('Supabase token verifier', () => {
  let issuer: TestIssuer;
  let verify: ReturnType<typeof createSupabaseTokenVerifier>;

  beforeAll(async () => {
    issuer = await createTestIssuer();
    verify = createSupabaseTokenVerifier({ supabaseUrl: TEST_SUPABASE_URL, keySet: issuer.keySet });
  });

  it('accepts a valid token and extracts identity, AAL and authentication time', async () => {
    const sub = randomUUID();
    const identity = await verify(
      await issuer.mint({ sub, email: 'Person@Example.test', aal: 'aal2', authAgeSeconds: 120 }),
    );
    expect(identity).toMatchObject({ subject: sub, email: 'person@example.test', aal: 'aal2' });
    const age = Date.now() - (identity?.authenticatedAt.getTime() ?? 0);
    expect(age).toBeGreaterThan(110_000);
    expect(age).toBeLessThan(130_000);
  });

  it.each([
    ['expired', { expiresInSeconds: -120 }],
    ['wrong issuer', { issuer: 'https://evil.supabase.co/auth/v1' }],
    ['wrong audience', { audience: 'service_role' }],
    ['non-authenticated role', { role: 'anon' }],
    ['anonymous user', { isAnonymous: true }],
    ['non-UUID subject', { sub: 'admin' }],
  ] as const)('rejects a token with %s', async (_label, claims) => {
    expect(await verify(await issuer.mint(claims))).toBeNull();
  });

  it('rejects a token signed by another key (forgery)', async () => {
    const other = await createTestIssuer();
    expect(await verify(await other.mint())).toBeNull();
  });

  it('rejects shared-secret (HS256) and unsigned tokens', async () => {
    const now = Math.floor(Date.now() / 1000);
    const hs = await new SignJWT({ role: 'authenticated', aal: 'aal2' })
      .setProtectedHeader({ alg: 'HS256', kid: 'test-key' })
      .setSubject(randomUUID())
      .setIssuer(TEST_ISSUER)
      .setAudience('authenticated')
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(new TextEncoder().encode('super-secret-shared-key-0123456789'));
    expect(await verify(hs)).toBeNull();
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        sub: randomUUID(),
        iss: TEST_ISSUER,
        aud: 'authenticated',
        role: 'authenticated',
        exp: now + 600,
        iat: now,
      }),
    ).toString('base64url');
    expect(await verify(`${header}.${payload}.`)).toBeNull();
  });

  it('rejects a tampered payload', async () => {
    const [h, p, s] = (await issuer.mint({ aal: 'aal1' })).split('.');
    const claims = JSON.parse(Buffer.from(p ?? '', 'base64url').toString()) as Record<
      string,
      unknown
    >;
    claims.aal = 'aal2';
    const forged = `${h ?? ''}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s ?? ''}`;
    expect(await verify(forged)).toBeNull();
  });

  it('throws (→ 503) when the key set cannot be fetched, instead of denying silently', async () => {
    const outage = createSupabaseTokenVerifier({
      supabaseUrl: TEST_SUPABASE_URL,
      keySet: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(outage(await issuer.mint())).rejects.toThrow('fetch failed');
  });
});
