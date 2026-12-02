import { describe, expect, it } from 'vitest';
import { ConfigError, loadApiConfig, parsePort } from '../src/config.js';

const PROD_DB = 'postgresql://billing_api:x@db.example.test:5432/billing?sslmode=require';
/** A complete, valid production environment for the API. */
const PROD = {
  NODE_ENV: 'production',
  APP_ENV: 'production',
  DATABASE_URL: PROD_DB,
  API_CURSOR_SECRET: 'x'.repeat(32),
};

describe('API config', () => {
  it('uses development defaults (no database required)', () => {
    const cfg = loadApiConfig({});
    expect(cfg).toEqual({
      host: '127.0.0.1',
      port: 3000,
      version: '0.0.0-dev',
      logLevel: 'info',
      production: false,
      appEnv: 'local',
      corsOrigins: [],
      cursorSecret: cfg.cursorSecret,
    });
    expect(cfg.cursorSecret.length).toBeGreaterThanOrEqual(32);
  });

  it('prefers platform PORT over API_PORT and binds all interfaces in production', () => {
    const cfg = loadApiConfig({ ...PROD, PORT: '10000', API_PORT: '3000' });
    expect(cfg.port).toBe(10000);
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.databaseUrl).toBe(PROD_DB);
    expect(cfg.appEnv).toBe('production');
  });

  it('rejects invalid ports', () => {
    expect(() => parsePort('abc', 1, 'X')).toThrow(ConfigError);
    expect(() => parsePort('70000', 1, 'X')).toThrow(ConfigError);
    expect(() => parsePort('-1', 1, 'X')).toThrow(ConfigError);
    expect(parsePort(' ', 42, 'X')).toBe(42);
  });

  it('validates DATABASE_URL (IMP-02)', () => {
    expect(() => loadApiConfig({ ...PROD, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
    expect(() => loadApiConfig({ DATABASE_URL: 'mysql://x@y/z' })).toThrow(ConfigError);
    expect(() =>
      loadApiConfig({ DATABASE_URL: 'postgresql://billing_migrator:x@127.0.0.1/billing_dev' }),
    ).toThrow(/runtime identity/);
    expect(() =>
      loadApiConfig({ ...PROD, DATABASE_URL: PROD_DB.replace('?sslmode=require', '') }),
    ).toThrow(/sslmode/);
    expect(
      loadApiConfig({ DATABASE_URL: 'postgresql://billing_api:x@127.0.0.1:54329/billing_dev' })
        .databaseUrl,
    ).toContain('billing_api');
  });

  it('validates CORS origins and the cursor secret (IMP-03)', () => {
    expect(
      loadApiConfig({ ...PROD, API_CORS_ORIGINS: 'https://app.example.test' }).corsOrigins,
    ).toEqual(['https://app.example.test']);
    expect(() => loadApiConfig({ ...PROD, API_CORS_ORIGINS: '*' })).toThrow(ConfigError);
    expect(() =>
      loadApiConfig({ ...PROD, API_CORS_ORIGINS: 'https://app.example.test/path' }),
    ).toThrow(/exact origins/);
    expect(() => loadApiConfig({ ...PROD, API_CORS_ORIGINS: 'http://app.example.test' })).toThrow(
      /https/,
    );
    expect(() => loadApiConfig({ ...PROD, API_CURSOR_SECRET: '' })).toThrow(
      /required in production/,
    );
    expect(() => loadApiConfig({ API_CURSOR_SECRET: 'short' })).toThrow(/at least 32/);
  });

  it('requires an explicit staging/production APP_ENV in production (IMP-05)', () => {
    const { APP_ENV: _omit, ...noEnv } = PROD;
    expect(() => loadApiConfig(noEnv)).toThrow(/APP_ENV/);
    expect(() => loadApiConfig({ ...PROD, APP_ENV: 'local' })).toThrow(/staging or production/);
    expect(loadApiConfig({ ...PROD, APP_ENV: 'staging' }).appEnv).toBe('staging');
    expect(() => loadApiConfig({ APP_ENV: 'production' })).toThrow(/NODE_ENV=production/);
    expect(loadApiConfig({ APP_ENV: 'test' }).appEnv).toBe('test');
  });
});
