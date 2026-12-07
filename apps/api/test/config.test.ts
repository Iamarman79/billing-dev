import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadApiConfig, parsePort } from '../src/config.js';

const PROD_DB = 'postgresql://billing_api:x@db.example.test:5432/billing?sslmode=require';
/** A complete, valid production environment for the API. */
const PROD = {
  NODE_ENV: 'production',
  APP_ENV: 'production',
  DATABASE_URL: PROD_DB,
  API_CURSOR_SECRET: 'x'.repeat(32),
  SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_test_only_value', // gitleaks:allow
  WEB_APP_URL: 'https://app.example.test',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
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
      recurringRunMinutes: 15,
      webAppUrl: 'http://127.0.0.1:5173',
      // Private document storage defaults to the git-ignored .local folder (IMP-19).
      objectStoreDir: path.resolve(process.cwd(), '../../.local/objects'),
    });
    expect(cfg.cursorSecret.length).toBeGreaterThanOrEqual(32);
    expect(loadApiConfig(PROD).objectStoreDir).toBeUndefined(); // explicit in production
  });

  it('reads the recurring-draft interval (0 turns the timer off) and rejects nonsense', () => {
    expect(loadApiConfig({ RECURRING_RUN_MINUTES: '0' }).recurringRunMinutes).toBe(0);
    expect(() => loadApiConfig({ RECURRING_RUN_MINUTES: '-5' })).toThrow(/RECURRING_RUN_MINUTES/);
    expect(() => loadApiConfig({ RECURRING_RUN_MINUTES: '5000' })).toThrow(/RECURRING_RUN_MINUTES/);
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

  it('validates Supabase settings (IMP-06)', () => {
    expect(loadApiConfig(PROD).supabaseUrl).toBe('https://abcdefghijklmnopqrst.supabase.co');
    for (const missing of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'WEB_APP_URL'] as const) {
      expect(() => loadApiConfig({ ...PROD, [missing]: '' })).toThrow(new RegExp(missing));
    }
    // The dashboard link is a common copy-paste mistake.
    expect(() =>
      loadApiConfig({
        ...PROD,
        SUPABASE_URL: 'https://supabase.com/dashboard/project/abcdefghijklmnopqrst',
      }),
    ).toThrow(/project API URL/);
    expect(() => loadApiConfig({ ...PROD, SUPABASE_URL: 'http://abc.supabase.co' })).toThrow(
      /https/,
    );
    expect(() => loadApiConfig({ ...PROD, SUPABASE_SECRET_KEY: 'sb_publishable_abc' })).toThrow(
      /not the publishable key/,
    );
    expect(() => loadApiConfig({ ...PROD, WEB_APP_URL: 'http://app.example.test' })).toThrow(
      /https/,
    );
    expect(
      loadApiConfig({ SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co/' }).supabaseUrl,
    ).toBe('https://abcdefghijklmnopqrst.supabase.co');
  });
});
