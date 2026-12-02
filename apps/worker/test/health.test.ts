import type { AddressInfo } from 'node:net';
import type { HealthCheckResult } from '@billing/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type WorkerReadinessCheck, createHealthServer } from '../src/health.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

async function start(check: WorkerReadinessCheck): Promise<string> {
  const server = createHealthServer({ version: '1.0.0', readinessChecks: [check] });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  close = () =>
    new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

describe('worker health server', () => {
  it('serves liveness', async () => {
    const base = await start(() => ({ name: 'runner', status: 'ok' }));
    const res = await fetch(`${base}/health/live`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ status: 'ok', service: 'worker', version: '1.0.0' });
  });

  it('serves readiness from runner state', async () => {
    let status: HealthCheckResult['status'] = 'ok';
    const base = await start(() => ({ name: 'runner', status }));
    expect((await fetch(`${base}/health/ready`)).status).toBe(200);
    status = 'unavailable';
    const res = await fetch(`${base}/health/ready`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: 'unavailable', checks: [{ name: 'runner' }] });
  });

  it('rejects other routes and methods', async () => {
    const base = await start(() => ({ name: 'runner', status: 'ok' }));
    expect((await fetch(`${base}/jobs`)).status).toBe(404);
    expect((await fetch(`${base}/health/live`, { method: 'POST' })).status).toBe(405);
  });

  it('awaits asynchronous checks and reports a throwing check as unavailable', async () => {
    const ok = await start(() => Promise.resolve({ name: 'database', status: 'ok' }));
    expect(await (await fetch(`${ok}/health/ready`)).json()).toMatchObject({
      status: 'ok',
      checks: [{ name: 'database', status: 'ok' }],
    });
    await close?.();
    const failing = await start(() => Promise.reject(new Error('secret-host:5432 refused')));
    const res = await fetch(`${failing}/health/ready`);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('secret-host');
  });
});
