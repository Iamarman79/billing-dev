import { createLogger } from '@billing/shared';
import {
  ErrorEnvelope,
  IDEMPOTENCY_HEADER,
  IdempotencyKey,
  ListQuery,
  RevisionAction,
  dataEnvelope,
  decimalString,
  listEnvelope,
} from '@billing/validation';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { ApiError, revisionConflict } from '../src/http/api-error.js';
import type { Authenticator } from '../src/http/auth.js';
import { principalOf, requirePermission } from '../src/http/auth.js';
import { decodeCursor, encodeCursor } from '../src/http/cursor.js';
import { sendContract } from '../src/http/respond.js';
import { parseRequest } from '../src/http/validate.js';

/**
 * Contract tests (IMP-03; TR-11; AT-18/22/27). A synthetic "probe" resource is mounted
 * through the real `routes` hook, so every request passes the production middleware:
 * auth, JSON parsing, validation and the single error handler.
 */

const SECRET_MARKERS = ['postgresql://', 'password', 'stack', ' at ', 'SELECT ', 'node_modules'];
const silent = createLogger({ service: 'api', sink: () => undefined });
// Fixed, test-only value (not a real secret). gitleaks:allow
const CURSOR_SECRET = 'test-cursor-secret-0123456789abcdef'; // gitleaks:allow

const TOKENS: Record<string, string[]> = {
  'token-writer': ['probe.read', 'probe.write'],
  'token-reader': ['probe.read'],
};
const authenticator: Authenticator = (token) =>
  Promise.resolve(
    token === 'token-verifier-down'
      ? Promise.reject(new Error('jwks fetch failed: https://secret.internal'))
      : TOKENS[token] === undefined
        ? null
        : { userId: '00000000-0000-4000-8000-000000000001', permissions: new Set(TOKENS[token]) },
  );

const ProbeInput = z.strictObject({
  name: z.string().min(1).max(50),
  amount: decimalString({ scale: 2, positive: true }),
});
const Probe = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  amount: z.string(),
  revision: z.int(),
});
const ROWS = Array.from({ length: 30 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
  name: `Synthetic probe ${String(i + 1)}`,
  amount: '100.00',
  revision: 3,
}));

function buildApp(withAuth = true) {
  return createApp({
    version: 'test',
    logger: silent,
    cursorSecret: CURSOR_SECRET,
    corsOrigins: ['https://app.example.test'],
    ...(withAuth ? { authenticator } : {}),
    routes(router, ctx) {
      router.get('/probes', requirePermission('probe.read'), (req, res) => {
        const query = parseRequest(ListQuery, 'query', req.query);
        const filters = {};
        const after =
          query.cursor === undefined
            ? undefined
            : String(decodeCursor(query.cursor, filters, ctx.cursorSecret).after[0]);
        const start = after === undefined ? 0 : ROWS.findIndex((r) => r.id === after) + 1;
        const page = ROWS.slice(start, start + query.limit);
        const last = page.at(-1);
        const more = start + query.limit < ROWS.length && last !== undefined;
        sendContract(res, ctx.logger, listEnvelope(Probe), {
          data: page,
          nextCursor: more ? encodeCursor({ after: [last.id] }, filters, ctx.cursorSecret) : null,
          requestId: String(res.locals.requestId),
        });
      });
      router.post('/probes', requirePermission('probe.write'), (req, res) => {
        parseRequest(
          z.object({ [IDEMPOTENCY_HEADER.toLowerCase()]: IdempotencyKey }),
          'headers',
          req.headers,
        );
        const body = parseRequest(ProbeInput, 'body', req.body);
        principalOf(res);
        sendContract(
          res,
          ctx.logger,
          dataEnvelope(Probe),
          {
            data: { id: ROWS[0]?.id ?? '', ...body, revision: 1 },
            requestId: String(res.locals.requestId),
          },
          201,
        );
      });
      router.post('/probes/:id/approve', requirePermission('probe.write'), (req) => {
        const body = parseRequest(RevisionAction, 'body', req.body);
        if (body.expectedRevision !== 3) throw revisionConflict(3);
        throw new ApiError('IDEMPOTENCY_MISMATCH');
      });
      router.get('/probes/broken-contract', requirePermission('probe.read'), (_req, res) => {
        // Server bug: number instead of decimal string must never reach the client.
        sendContract(res, ctx.logger, dataEnvelope(Probe), {
          data: { id: 'not-a-uuid', name: 'x', amount: 1 as unknown as string, revision: 1 },
          requestId: String(res.locals.requestId),
        });
      });
      router.get('/probes/crash', () => {
        throw new Error('db exploded: postgresql://billing_api:password@db.internal/billing');
      });
      router.get('/probes/busy', () => {
        throw new ApiError('UNAVAILABLE', { retryAfterSeconds: 30 });
      });
    },
  });
}

const app = buildApp();
const writer = { Authorization: 'Bearer token-writer' };
const reader = { Authorization: 'Bearer token-reader' };
// Synthetic Idempotency-Key UUID for tests. gitleaks:allow
const KEY = '7d8c9b0a-1e2f-4a3b-8c4d-5e6f7a8b9c0d'; // gitleaks:allow

/** Every error must match the published envelope, echo the request id and leak nothing. */
function expectEnvelope(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/application\/json/);
  expect(ErrorEnvelope.safeParse(res.body).success, JSON.stringify(res.body)).toBe(true);
  const body = res.body as z.infer<typeof ErrorEnvelope>;
  expect(body.error.code).toBe(code);
  expect(body.requestId).toBe(res.headers['x-request-id']);
  const raw = JSON.stringify(body);
  for (const marker of SECRET_MARKERS) expect(raw).not.toContain(marker);
  expect(res.headers['cache-control']).toBe('no-store');
  return body;
}

describe('400 MALFORMED_REQUEST', () => {
  it('rejects invalid JSON without echoing it', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .set('Content-Type', 'application/json')
      .send('{"name": "x", password: "hunter2"');
    const body = expectEnvelope(res, 400, 'MALFORMED_REQUEST');
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('rejects non-JSON bodies', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .set('Content-Type', 'text/plain')
      .send('name=x');
    expectEnvelope(res, 400, 'MALFORMED_REQUEST');
  });

  it('rejects oversized bodies', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .send({ name: 'x'.repeat(300_000), amount: '1.00' });
    expectEnvelope(res, 400, 'MALFORMED_REQUEST');
  });

  it('requires a valid Idempotency-Key on financial-style mutations', async () => {
    const missing = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .send({ name: 'a', amount: '1.00' });
    const body = expectEnvelope(missing, 400, 'MALFORMED_REQUEST');
    expect(body.error.fields[0]?.path).toBe('headers.idempotency-key');
    const bad = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .set(IDEMPOTENCY_HEADER, 'not-a-uuid')
      .send({ name: 'a', amount: '1.00' });
    expectEnvelope(bad, 400, 'MALFORMED_REQUEST');
  });
});

describe('401 AUTH_REQUIRED (fail closed)', () => {
  it.each([
    ['no token', {}],
    ['unknown token', { Authorization: 'Bearer nope' }],
    ['wrong scheme', { Authorization: 'Basic dXNlcjpwYXNz' }],
    ['malformed bearer', { Authorization: 'Bearer a b' }],
  ])('%s', async (_label, headers) => {
    const res = await request(app)
      .get('/api/v1/probes')
      .set(headers as Record<string, string>);
    const body = expectEnvelope(res, 401, 'AUTH_REQUIRED');
    expect(body.error.fields).toEqual([]);
  });

  it('does not reveal whether a route exists to unauthenticated callers', async () => {
    const existing = await request(app).get('/api/v1/probes');
    const missing = await request(app).get('/api/v1/definitely-not-a-route');
    expect(existing.status).toBe(401);
    expect(missing.status).toBe(401);
    expect((missing.body as { error: unknown }).error).toEqual(
      (existing.body as { error: unknown }).error,
    );
  });

  it('denies every resource when no authenticator is configured (pre-IMP-06 default)', async () => {
    const res = await request(buildApp(false)).get('/api/v1/probes').set(writer);
    expectEnvelope(res, 401, 'AUTH_REQUIRED');
  });

  it('reports a verifier outage as 503 with Retry-After, not as the caller’s fault', async () => {
    const res = await request(app)
      .get('/api/v1/probes')
      .set({ Authorization: 'Bearer token-verifier-down' });
    expectEnvelope(res, 503, 'UNAVAILABLE');
    expect(res.headers['retry-after']).toBe('5');
  });
});

describe('403 FORBIDDEN', () => {
  it('denies an authenticated caller without the permission', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(reader)
      .set(IDEMPOTENCY_HEADER, KEY)
      .send({ name: 'a', amount: '1.00' });
    expectEnvelope(res, 403, 'FORBIDDEN');
  });
});

describe('404 NOT_FOUND', () => {
  it('for unknown routes, after authentication', async () => {
    const res = await request(app).get('/api/v1/no-such-thing').set(reader);
    expectEnvelope(res, 404, 'NOT_FOUND');
  });
});

describe('409 conflicts', () => {
  it('REVISION_CONFLICT returns the latest revision (BSD-006 §24)', async () => {
    const res = await request(app)
      .post(`/api/v1/probes/${ROWS[0]?.id ?? ''}/approve`)
      .set(writer)
      .send({ expectedRevision: 2 });
    const body = expectEnvelope(res, 409, 'REVISION_CONFLICT');
    expect(body.error.latestRevision).toBe(3);
  });

  it('IDEMPOTENCY_MISMATCH', async () => {
    const res = await request(app)
      .post(`/api/v1/probes/${ROWS[0]?.id ?? ''}/approve`)
      .set(writer)
      .send({ expectedRevision: 3 });
    expectEnvelope(res, 409, 'IDEMPOTENCY_MISMATCH');
  });
});

describe('422 VALIDATION_FAILED', () => {
  it('returns safe field errors with paths', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .set(IDEMPOTENCY_HEADER, KEY)
      .send({ name: '', amount: 10000, isAdmin: true });
    const body = expectEnvelope(res, 422, 'VALIDATION_FAILED');
    const paths = body.error.fields.map((f) => f.path).sort();
    expect(paths).toEqual(['body.amount', 'body.isAdmin', 'body.name']);
    expect(body.error.fields.find((f) => f.path === 'body.isAdmin')?.code).toBe('unrecognized_key');
  });

  it('rejects money sent as a JSON number', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .set(IDEMPOTENCY_HEADER, KEY)
      .send({ name: 'a', amount: 10.5 });
    const body = expectEnvelope(res, 422, 'VALIDATION_FAILED');
    expect(body.error.fields).toEqual([expect.objectContaining({ path: 'body.amount' })]);
  });

  it('rejects out-of-range pagination and tampered cursors', async () => {
    expectEnvelope(
      await request(app).get('/api/v1/probes?limit=101').set(reader),
      422,
      'VALIDATION_FAILED',
    );
    const first = await request(app).get('/api/v1/probes?limit=5').set(reader);
    const cursor = (first.body as { nextCursor: string }).nextCursor;
    const tampered = `${cursor.slice(0, -2)}xx`;
    const res = await request(app)
      .get(`/api/v1/probes?cursor=${encodeURIComponent(tampered)}`)
      .set(reader);
    const body = expectEnvelope(res, 422, 'VALIDATION_FAILED');
    expect(body.error.fields[0]?.path).toBe('query.cursor');
  });
});

describe('5xx never leak internals', () => {
  it('500 for unexpected errors (no message, SQL, URL or stack)', async () => {
    const lines: string[] = [];
    const logged = createApp({
      version: 't',
      logger: createLogger({ service: 'api', sink: (l) => lines.push(l) }),
      authenticator,
      routes(router) {
        router.get('/crash', () => {
          throw new Error('db exploded: postgresql://billing_api:password@db.internal/billing');
        });
      },
    });
    const res = await request(logged).get('/api/v1/crash').set(reader);
    expectEnvelope(res, 500, 'INTERNAL_ERROR');
    expect(lines.join('\n')).not.toContain('password@');
  });

  it('500 when a handler breaks its own response contract', async () => {
    const res = await request(app).get('/api/v1/probes/broken-contract').set(reader);
    const body = expectEnvelope(res, 500, 'INTERNAL_ERROR');
    expect(JSON.stringify(body)).not.toContain('not-a-uuid');
  });

  it('503 with Retry-After', async () => {
    const res = await request(app).get('/api/v1/probes/busy').set(reader);
    expectEnvelope(res, 503, 'UNAVAILABLE');
    expect(res.headers['retry-after']).toBe('30');
  });
});

describe('success responses', () => {
  it('201 with a contract-valid data envelope', async () => {
    const res = await request(app)
      .post('/api/v1/probes')
      .set(writer)
      .set(IDEMPOTENCY_HEADER, KEY)
      .send({ name: 'a', amount: '10.50' });
    expect(res.status).toBe(201);
    expect(dataEnvelope(Probe).safeParse(res.body).success).toBe(true);
    expect((res.body as { data: { amount: string } }).data.amount).toBe('10.50');
  });

  it('cursor pagination walks every row exactly once (default 25, stable order)', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string =
        cursor === null ? '/api/v1/probes' : `/api/v1/probes?cursor=${encodeURIComponent(cursor)}`;
      const res = await request(app).get(url).set(reader);
      expect(res.status).toBe(200);
      const body = listEnvelope(Probe).parse(res.body);
      if (pages === 0) expect(body.data).toHaveLength(25);
      seen.push(...body.data.map((r) => r.id));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(2);
    expect(seen).toEqual(ROWS.map((r) => r.id));
  });

  it('API responses are not cacheable or sniffable', async () => {
    const res = await request(app).get('/api/v1/probes').set(reader);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });
});

describe('signed cursors', () => {
  it('are bound to their filters', () => {
    const cursor = encodeCursor(
      { after: ['2026-12-02', ROWS[0]?.id ?? ''] },
      { status: 'DRAFT' },
      CURSOR_SECRET,
    );
    expect(decodeCursor(cursor, { status: 'DRAFT' }, CURSOR_SECRET).after[0]).toBe('2026-12-02');
    expect(() => decodeCursor(cursor, { status: 'ISSUED' }, CURSOR_SECRET)).toThrow(ApiError);
    expect(() =>
      decodeCursor(cursor, { status: 'DRAFT' }, 'another-secret-0123456789abcdefgh'),
    ).toThrow(ApiError);
    expect(() => decodeCursor('garbage', {}, CURSOR_SECRET)).toThrow(ApiError);
  });
});

describe('CORS allowlist', () => {
  it('allows only configured origins', async () => {
    const ok = await request(app)
      .options('/api/v1/probes')
      .set('Origin', 'https://app.example.test');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe('https://app.example.test');
    expect(ok.headers['access-control-allow-credentials']).toBeUndefined();
    const evil = await request(app)
      .options('/api/v1/probes')
      .set('Origin', 'https://evil.example.test');
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('OpenAPI endpoint', () => {
  it('serves the contract publicly with the app version', async () => {
    const res = await request(app).get('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ openapi: '3.1.0', info: { version: 'test' } });
  });
});
