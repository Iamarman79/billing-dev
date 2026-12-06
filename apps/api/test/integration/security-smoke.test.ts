import { randomUUID } from 'node:crypto';
import { createRuntimePool } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { createLogger } from '@billing/shared';
import { ErrorEnvelope, MFA_REQUIRED_ROLES } from '@billing/validation';
import type { Router } from 'express';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createIdentityRepository } from '../../src/identity/repository.js';
import { createSupabaseTokenVerifier } from '../../src/identity/token-verifier.js';
import { registerFileRoute } from '../../src/invoices/documents.js';
import { registerApiRoutes } from '../../src/routes.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/**
 * IMP-24 P0 security smoke (SRS §15, SR-X01): sweeps EVERY route the server mounts.
 * Anonymous and forged/expired tokens get 401 everywhere; a VIEWER cannot change
 * anything except their own session/profile; nothing answers 500 to junk input; error
 * bodies always use the envelope and never echo internals.
 */
function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

const SECRET = 'imp24-cursor-secret-0123456789abcdef'; // gitleaks:allow (synthetic test value)

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
type Method = (typeof METHODS)[number];
interface Route {
  method: Method;
  path: string;
}

/** Records each route a module registers, then registers it for real. */
function recording(router: Router, into: Route[]): Router {
  return new Proxy(router, {
    get(target, key, receiver) {
      if (typeof key === 'string' && (METHODS as readonly string[]).includes(key)) {
        return (path: string, ...handlers: unknown[]) => {
          into.push({ method: key as Method, path });
          return (target[key as Method] as (...a: unknown[]) => unknown)(path, ...handlers);
        };
      }
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

const concrete = (path: string) => `/api/v1${path.replace(/:[A-Za-z]+/g, randomUUID())}`;

/**
 * POSTs a VIEWER may legitimately make: accepting their own invitation, and asking for a
 * 5-minute download link (a read: viewers may download issued PDFs, SR-04).
 */
const VIEWER_SELF_SERVICE = new Set(['post /invitations/accept', 'post /documents/:id/link']);

describe('P0 security smoke: every route (IMP-24)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const routes: Route[] = [];
  const viewer = { sub: randomUUID(), email: 'viewer@example.test' };

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp24-security',
      production: false,
      variableName: 'DATABASE_URL',
    });
    issuer = await createTestIssuer();
    await pool.query(
      `WITH u AS (INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, 'Synthetic viewer') RETURNING id)
       INSERT INTO billing.user_roles (user_id, role_id) SELECT u.id, r.id FROM u, billing.roles r WHERE r.code = 'VIEWER'`,
      [viewer.sub, viewer.email],
    );
    const identity = createIdentityRepository(pool);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: SECRET,
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (i) => identity.loadPrincipal(i),
      mfaRoles: MFA_REQUIRED_ROLES,
      publicRoutes: (router) => {
        registerFileRoute(router, {
          pool,
          store: null,
          secret: SECRET,
        });
      },
      routes: (router, ctx) => {
        registerApiRoutes(recording(router, routes), ctx, {
          pool,
          identity,
          idp: undefined,
          cipher: undefined,
          webAppUrl: 'http://localhost:5173',
        });
      },
    });
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  const send = (route: Route, headers: Record<string, string>) => {
    const agent = request(app);
    return agent[route.method](concrete(route.path))
      .set(headers)
      .set('Idempotency-Key', randomUUID())
      .send({ junk: '<script>alert(1)</script>', amount: 'NaN' });
  };

  function expectEnvelope(res: request.Response, label: string) {
    expect(ErrorEnvelope.safeParse(res.body).success, `${label}: ${JSON.stringify(res.body)}`).toBe(
      true,
    );
    const text = JSON.stringify(res.body);
    expect(text, label).not.toMatch(
      /stack|at Object\.|node_modules|SELECT |billing\.\w+|<script>/i,
    );
  }

  it('the sweep covers the whole P0 surface', () => {
    expect(routes.length).toBeGreaterThan(60);
    const paths = new Set(routes.map((r) => r.path.split('/')[1]));
    for (const area of [
      'me',
      'invoices',
      'payments',
      'clients',
      'services',
      'settings',
      'dashboard',
      'jobs',
    ]) {
      expect([...paths], area).toContain(area);
    }
  });

  it('anonymous requests get 401 on every route', async () => {
    for (const r of routes) {
      const res = await send(r, {});
      const label = `${r.method.toUpperCase()} ${r.path}`;
      expect(res.status, label).toBe(401);
      expectEnvelope(res, label);
    }
  });

  it('forged, expired, wrong-audience and anonymous-session tokens get 401', async () => {
    const other = await createTestIssuer(); // same issuer URL, different signing key
    const tokens = {
      forged: await other.mint({ sub: viewer.sub, email: viewer.email }),
      expired: await issuer.mint({ sub: viewer.sub, email: viewer.email, expiresInSeconds: -60 }),
      audience: await issuer.mint({
        sub: viewer.sub,
        email: viewer.email,
        audience: 'someone-else',
      }),
      anonymous: await issuer.mint({ sub: viewer.sub, email: viewer.email, isAnonymous: true }),
      garbage: 'not.a.jwt',
    };
    const sample = routes.filter((_, i) => i % 5 === 0);
    for (const [kind, token] of Object.entries(tokens)) {
      for (const r of sample) {
        const res = await send(r, { Authorization: `Bearer ${token}` });
        expect(res.status, `${kind} ${r.method} ${r.path}`).toBe(401);
      }
    }
  });

  it('a VIEWER cannot change anything outside their own profile, and nothing 500s', async () => {
    const auth = {
      Authorization: `Bearer ${await issuer.mint({ sub: viewer.sub, email: viewer.email, aal: 'aal2', authAgeSeconds: 60 })}`,
    };
    const writesAllowed: string[] = [];
    for (const r of routes) {
      const res = await send(r, auth);
      const key = `${r.method} ${r.path}`;
      expect(res.status, `${key}: ${JSON.stringify(res.body)}`).toBeLessThan(500);
      if (res.status >= 400) expectEnvelope(res, key);
      if (r.method !== 'get' && res.status !== 403 && !VIEWER_SELF_SERVICE.has(key))
        writesAllowed.push(`${key} → ${String(res.status)}`);
    }
    expect(writesAllowed).toEqual([]);
    for (const key of VIEWER_SELF_SERVICE)
      expect(routes.map((r) => `${r.method} ${r.path}`)).toContain(key);
  });

  it('the public file route rejects tampered and missing tokens without touching storage', async () => {
    for (const token of ['x', 'a'.repeat(200), `${randomUUID()}.${randomUUID()}`]) {
      const res = await request(app).get(`/api/v1/files/${token}`);
      expect([400, 403, 404], token).toContain(res.status);
    }
  });
});
