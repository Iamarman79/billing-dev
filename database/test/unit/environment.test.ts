import { describe, expect, it } from 'vitest';
import {
  DatabaseConfigError,
  createEnvironmentCheck,
  parseAppEnvironment,
} from '../../src/index.js';

describe('APP_ENV (IMP-05 environment separation)', () => {
  it('defaults to local in development', () => {
    expect(parseAppEnvironment({})).toBe('local');
    expect(parseAppEnvironment({ APP_ENV: 'test' })).toBe('test');
  });

  it('must be explicit and deployable in production', () => {
    expect(() => parseAppEnvironment({ NODE_ENV: 'production' })).toThrow(DatabaseConfigError);
    expect(() => parseAppEnvironment({ NODE_ENV: 'production', APP_ENV: 'local' })).toThrow(
      DatabaseConfigError,
    );
    expect(parseAppEnvironment({ NODE_ENV: 'production', APP_ENV: 'staging' })).toBe('staging');
    expect(parseAppEnvironment({ NODE_ENV: 'production', APP_ENV: 'production' })).toBe(
      'production',
    );
  });

  it('rejects unknown values and deployed values outside production mode', () => {
    expect(() => parseAppEnvironment({ APP_ENV: 'prod' })).toThrow(DatabaseConfigError);
    expect(() => parseAppEnvironment({ APP_ENV: 'staging' })).toThrow(/NODE_ENV=production/);
  });

  it('environment check reports only a code on mismatch', async () => {
    const codes: string[] = [];
    const pool = { query: () => Promise.resolve({ rows: [{ env: 'production' }] }) } as never;
    const check = createEnvironmentCheck(pool, 'staging', { onFailure: (c) => codes.push(c) });
    expect(await check()).toEqual({ name: 'environment', status: 'unavailable' });
    expect(codes).toEqual(['ENVIRONMENT_MISMATCH']);
  });
});
