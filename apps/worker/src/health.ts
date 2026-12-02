import { createServer, type Server } from 'node:http';
import {
  type HealthCheckResult,
  type HealthPayload,
  buildHealthPayload,
  httpStatusForHealth,
} from '@billing/shared';

/** A readiness check; may be synchronous (runner) or asynchronous (database). */
export type WorkerReadinessCheck = () => HealthCheckResult | Promise<HealthCheckResult>;

/** Minimal probe server for the worker (no framework, no business routes). */
export function createHealthServer(options: {
  version: string;
  readinessChecks: readonly WorkerReadinessCheck[];
}): Server {
  return createServer((req, res) => {
    const send = (status: number, body: HealthPayload | { error: { code: string } }): void => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    if (req.method !== 'GET') {
      send(405, { error: { code: 'METHOD_NOT_ALLOWED' } });
      return;
    }
    const path = (req.url ?? '').split('?')[0];
    if (path === '/health/live') {
      send(200, buildHealthPayload({ service: 'worker', version: options.version }));
      return;
    }
    if (path === '/health/ready') {
      void Promise.all(
        options.readinessChecks.map(async (check, index): Promise<HealthCheckResult> => {
          try {
            return await check();
          } catch {
            // A failing check is reported, never allowed to crash the probe.
            return { name: `check-${String(index)}`, status: 'unavailable' };
          }
        }),
      ).then((checks) => {
        const payload = buildHealthPayload({ service: 'worker', version: options.version, checks });
        send(httpStatusForHealth(payload.status), payload);
      });
      return;
    }
    send(404, { error: { code: 'NOT_FOUND' } });
  });
}
