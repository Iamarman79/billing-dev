import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deployMigrations } from '../../src/deploy-migrate.js';
import { createEnvironmentCheck, createRuntimePool } from '../../src/index.js';
import type { TestDatabase } from '../../src/testing/index.js';
import { newTestDatabase } from './helpers.js';

/**
 * Environment separation against a real database (IMP-05; AT-25/27): services and
 * deploy migrations only work against a database marked with their own APP_ENV.
 */
describe('environment separation', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase({ migrate: false });
  });
  afterAll(() => db.drop());

  async function markAs(value: string | null): Promise<void> {
    const admin = await db.connect('admin');
    try {
      const name = admin.escapeIdentifier(db.name);
      await admin.query(
        value === null
          ? `ALTER DATABASE ${name} RESET billing.environment`
          : `ALTER DATABASE ${name} SET billing.environment = ${admin.escapeLiteral(value)}`,
      );
    } finally {
      await admin.end();
    }
  }

  async function check(expected: 'test' | 'staging' | 'production') {
    const pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 't',
      production: false,
      variableName: 'DATABASE_URL',
    });
    try {
      return await createEnvironmentCheck(pool, expected)();
    } finally {
      await pool.end();
    }
  }

  it('readiness is ok only when the database marker equals APP_ENV', async () => {
    await markAs('test');
    expect(await check('test')).toEqual({ name: 'environment', status: 'ok' });
    expect((await check('production')).status).toBe('unavailable');
    await markAs('production');
    expect((await check('staging')).status).toBe('unavailable');
    expect((await check('production')).status).toBe('ok');
    await markAs(null);
    expect((await check('production')).status).toBe('unavailable');
  });

  it('a runtime session cannot fake the marker for other sessions', async () => {
    await markAs('production');
    const client = await db.connect('api');
    try {
      await client.query(`SET billing.environment = 'staging'`);
    } finally {
      await client.end();
    }
    expect((await check('staging')).status).toBe('unavailable');
  });

  it('deploy migrations refuse a database marked for another environment', async () => {
    await markAs('production');
    const staging = {
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      DIRECT_URL: db.urls.migrator,
    } as NodeJS.ProcessEnv;
    await expect(deployMigrations(staging)).rejects.toThrow(
      /marked "production" but APP_ENV is "staging"/,
    );
    await markAs(null);
    await expect(deployMigrations(staging)).rejects.toThrow(/marked "unset"/);
  });

  it('deploy migrations run when the marker matches, and never leak the password', async () => {
    await markAs('staging');
    const summary = await deployMigrations({
      NODE_ENV: 'production',
      APP_ENV: 'staging',
      DIRECT_URL: db.urls.migrator,
    });
    expect(summary).toContain('20261202120000_m01a_private_schema');
    expect(summary).not.toContain(decodeURIComponent(new URL(db.urls.migrator).password));
    expect(summary).toContain('(staging)');
  });
});
