import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseCheck, createRuntimePool, withCredentials } from '../../src/index.js';
import { freePort, type TestDatabase } from '../../src/testing/index.js';
import { newTestDatabase } from './helpers.js';

describe('runtime pool and readiness check against a real database', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase();
  });
  afterAll(() => db.drop());

  it('reports ok when the runtime identity can connect', async () => {
    const pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'billing-api-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    try {
      expect(await createDatabaseCheck(pool)()).toEqual({ name: 'database', status: 'ok' });
      const r = await pool.query<{ user: string; app: string }>(
        `SELECT current_user AS user, current_setting('application_name') AS app`,
      );
      expect(r.rows[0]).toEqual({ user: 'billing_api', app: 'billing-api-test' });
    } finally {
      await pool.end();
    }
  });

  it('reports unavailable with only an error code for a wrong password', async () => {
    const url = withCredentials(db.urls.api, 'billing_api', 'wrong-password-123456');
    const pool = createRuntimePool({
      url,
      applicationName: 't',
      production: false,
      variableName: 'DATABASE_URL',
    });
    const codes: string[] = [];
    try {
      const result = await createDatabaseCheck(pool, { onFailure: (c) => codes.push(c) })();
      expect(result).toEqual({ name: 'database', status: 'unavailable' });
      expect(codes).toEqual(['28P01']);
    } finally {
      await pool.end();
    }
  });

  it('reports unavailable when the server is unreachable', async () => {
    const url = new URL(db.urls.api);
    url.port = String(await freePort());
    const pool = createRuntimePool({
      url: url.toString(),
      applicationName: 't',
      production: false,
      variableName: 'DATABASE_URL',
    });
    const codes: string[] = [];
    try {
      const result = await createDatabaseCheck(pool, { onFailure: (c) => codes.push(c) })();
      expect(result.status).toBe('unavailable');
      expect(codes).toEqual(['ECONNREFUSED']);
    } finally {
      await pool.end();
    }
  });
});
