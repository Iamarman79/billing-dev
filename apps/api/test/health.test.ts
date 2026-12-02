import { createLogger } from '@billing/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const silent = createLogger({ service: 'api', sink: () => undefined });

describe('API health probes', () => {
  it('GET /health/live returns ok without caching', async () => {
    const res = await request(createApp({ version: '9.9.9', logger: silent })).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.body).toMatchObject({ status: 'ok', service: 'api', version: '9.9.9', checks: [] });
    expect(typeof (res.body as { time?: unknown }).time).toBe('string');
  });

  it('GET /health/ready is ok when all checks pass', async () => {
    const app = createApp({
      version: 'v',
      logger: silent,
      readinessChecks: [() => Promise.resolve({ name: 'stub', status: 'ok' })],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', checks: [{ name: 'stub', status: 'ok' }] });
  });

  it('GET /health/ready returns 503 when a check fails or throws', async () => {
    const app = createApp({
      version: 'v',
      logger: silent,
      readinessChecks: [() => Promise.reject(new Error('db down: secret-host:5432'))],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect((res.body as { status?: unknown }).status).toBe('unavailable');
    expect(JSON.stringify(res.body)).not.toContain('secret-host');
  });
});

describe('request IDs and fallback errors', () => {
  const app = createApp({ version: 'v', logger: silent });

  it('generates a UUID request id', async () => {
    const res = await request(app).get('/health/live');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('echoes a valid client UUID and replaces an invalid one', async () => {
    const valid = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
    const ok = await request(app).get('/health/live').set('X-Request-Id', valid);
    expect(ok.headers['x-request-id']).toBe(valid);
    // CR/LF cannot reach the server (Node's HTTP client rejects them), so use a
    // legal-but-untrusted value: it must be replaced, never reflected.
    const bad = await request(app)
      .get('/health/live')
      .set('X-Request-Id', '<script>alert(1)</script>');
    expect(bad.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('returns a safe JSON 404 envelope for unknown non-API routes', async () => {
    const res = await request(app).get('/no-such-page');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Resource not found.', fields: [] },
      requestId: res.headers['x-request-id'],
    });
  });

  it('logs request metadata without query strings', async () => {
    const lines: string[] = [];
    const logged = createApp({
      version: 'v',
      logger: createLogger({ service: 'api', sink: (l) => lines.push(l) }),
    });
    await request(logged).get('/health/live?token=SECRET');
    const entry = JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({
      msg: 'request',
      method: 'GET',
      path: '/health/live',
      status: 200,
    });
    expect(lines.join('\n')).not.toContain('SECRET');
  });
});
