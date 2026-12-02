import { describe, expect, it } from 'vitest';
import { ConfigError, loadWorkerConfig } from '../src/config.js';

describe('worker config', () => {
  it('uses development defaults (no database required)', () => {
    expect(loadWorkerConfig({})).toEqual({
      healthHost: '127.0.0.1',
      healthPort: 3100,
      tickMs: 5000,
      version: '0.0.0-dev',
      logLevel: 'info',
      production: false,
      appEnv: 'local',
    });
  });

  it('validates WORKER_DATABASE_URL (IMP-02)', () => {
    expect(() => loadWorkerConfig({ NODE_ENV: 'production', APP_ENV: 'staging' })).toThrow(
      /WORKER_DATABASE_URL/,
    );
    expect(() => loadWorkerConfig({ APP_ENV: 'nonsense' })).toThrow(ConfigError);
    expect(() =>
      loadWorkerConfig({ WORKER_DATABASE_URL: 'postgresql://billing_migrator:x@127.0.0.1/d' }),
    ).toThrow(/runtime identity/);
    expect(
      loadWorkerConfig({ WORKER_DATABASE_URL: 'postgresql://billing_worker:x@127.0.0.1/d' })
        .databaseUrl,
    ).toContain('billing_worker');
  });

  it('rejects out-of-range ticks', () => {
    expect(() => loadWorkerConfig({ WORKER_TICK_MS: '10' })).toThrow(ConfigError);
  });
});
