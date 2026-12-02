import { describe, expect, it } from 'vitest';
import {
  DatabaseConfigError,
  assertTlsForRemote,
  createDatabaseCheck,
  errorCode,
  fixtureId,
  isLoopbackHost,
  parseDatabaseUrl,
  parseRuntimeDatabaseUrl,
  redactDatabaseUrl,
  withCredentials,
} from '../../src/index.js';

describe('database URLs', () => {
  it('accepts postgres URLs and rejects anything else', () => {
    expect(parseDatabaseUrl('postgresql://u:p@localhost:5432/db').hostname).toBe('localhost');
    expect(() => parseDatabaseUrl('mysql://u@h/db')).toThrow(DatabaseConfigError);
    expect(() => parseDatabaseUrl('not a url')).toThrow(DatabaseConfigError);
    expect(() => parseDatabaseUrl('postgresql://u@host')).toThrow(DatabaseConfigError);
  });

  it('redacts passwords and query parameters for logs', () => {
    expect(
      redactDatabaseUrl('postgresql://u:s3cret@db.example.test:5432/app?sslmode=require'),
    ).toBe('postgresql://u:***@db.example.test:5432/app');
    expect(redactDatabaseUrl('::')).toBe('<invalid database URL>');
  });

  it('requires TLS for remote hosts in production only', () => {
    const opts = { production: true, name: 'DATABASE_URL' };
    expect(() => {
      assertTlsForRemote('postgresql://u:p@db.example.test/app', opts);
    }).toThrow(/sslmode=require/);
    expect(() => {
      assertTlsForRemote('postgresql://u:p@db.example.test/app?sslmode=disable', opts);
    }).toThrow(DatabaseConfigError);
    expect(() => {
      assertTlsForRemote('postgresql://u:p@db.example.test/app?sslmode=verify-full', opts);
    }).not.toThrow();
    expect(() => {
      assertTlsForRemote('postgresql://u:p@127.0.0.1/app', opts);
    }).not.toThrow();
    expect(() => {
      assertTlsForRemote('postgresql://u:p@db.example.test/app', { ...opts, production: false });
    }).not.toThrow();
  });

  it('recognises loopback hosts', () => {
    expect(['localhost', '127.0.0.1', '::1', '[::1]'].every(isLoopbackHost)).toBe(true);
    expect(isLoopbackHost('db.example.test')).toBe(false);
  });

  it('swaps credentials with URL encoding', () => {
    const url = withCredentials(
      'postgresql://a:b@localhost:5432/x',
      'billing_api',
      'p@ss/w:rd',
      'y',
    );
    const parsed = new URL(url);
    expect(parsed.username).toBe('billing_api');
    expect(decodeURIComponent(parsed.password)).toBe('p@ss/w:rd');
    expect(parsed.pathname).toBe('/y');
  });
});

describe('runtime database URLs', () => {
  const dev = { production: false, name: 'DATABASE_URL' };
  const prod = { production: true, name: 'DATABASE_URL' };

  it('are optional in development and required in production', () => {
    expect(parseRuntimeDatabaseUrl(undefined, dev)).toBeUndefined();
    expect(parseRuntimeDatabaseUrl('  ', dev)).toBeUndefined();
    expect(() => parseRuntimeDatabaseUrl(undefined, prod)).toThrow(/required in production/);
  });

  it('never accept the migration identity', () => {
    expect(() =>
      parseRuntimeDatabaseUrl('postgresql://billing_migrator:x@localhost/db', dev),
    ).toThrow(/runtime identity/);
  });

  it('require TLS for remote production hosts', () => {
    expect(() =>
      parseRuntimeDatabaseUrl('postgresql://billing_api:x@db.example.test/db', prod),
    ).toThrow(/sslmode/);
    expect(
      parseRuntimeDatabaseUrl(
        'postgresql://billing_api:x@db.example.test/db?sslmode=require',
        prod,
      ),
    ).toContain('billing_api');
  });
});

describe('fixture IDs', () => {
  it('are deterministic RFC 4122 version-5 UUIDs', () => {
    const id = fixtureId('currency', 'INR');
    expect(id).toBe(fixtureId('currency', 'INR'));
    expect(id).not.toBe(fixtureId('currency', 'USD'));
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('database readiness check', () => {
  it('returns ok when the query succeeds', async () => {
    const check = createDatabaseCheck({ query: () => Promise.resolve({}) } as never);
    expect(await check()).toEqual({ name: 'database', status: 'ok' });
  });

  it('times out instead of hanging', async () => {
    const codes: string[] = [];
    const check = createDatabaseCheck({ query: () => new Promise(() => undefined) } as never, {
      timeoutMs: 20,
      onFailure: (c) => codes.push(c),
    });
    expect(await check()).toEqual({ name: 'database', status: 'unavailable' });
    expect(codes).toEqual(['TIMEOUT']);
  });

  it('exposes only a sanitised error code', () => {
    expect(errorCode({ code: '28P01', message: 'password authentication failed for user x' })).toBe(
      '28P01',
    );
    expect(errorCode({ code: 'has spaces; DROP' })).toBe('UNKNOWN');
    expect(errorCode(new Error('boom'))).toBe('UNKNOWN');
  });
});
