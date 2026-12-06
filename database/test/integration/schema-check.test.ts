import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSchemaCheck,
  expectedRelations,
  missingRelations,
  pendingMigrations,
  shippedMigrations,
} from '../../src/index.js';
import type { TestDatabase } from '../../src/testing/index.js';
import { newTestDatabase } from './helpers.js';

/** Detecting a database that is behind the code ("run pnpm db:up"). */
describe('schema checks', () => {
  let current: TestDatabase;
  beforeAll(async () => {
    current = await newTestDatabase();
  });
  afterAll(async () => {
    await current.drop();
  });

  it('report nothing pending on an up-to-date database', async () => {
    const migrator = await current.connect('migrator');
    const api = await current.connect('api');
    try {
      expect(shippedMigrations().length).toBeGreaterThanOrEqual(6);
      expect(await pendingMigrations(migrator)).toEqual([]);
      expect(await missingRelations(api)).toEqual([]); // works for a runtime role
      expect(await createSchemaCheck(api)()).toEqual({ name: 'schema', status: 'ok' });
    } finally {
      await migrator.end();
      await api.end();
    }
  });

  it('name the missing tables and mark readiness down on a database that is behind', async () => {
    // Simulate a later migration not applied: its table is absent.
    const admin = await current.connect('admin');
    await admin.query('ALTER TABLE billing.invoice_snapshots RENAME TO invoice_snapshots_hidden');
    const api = await current.connect('api');
    try {
      expect(await missingRelations(api)).toEqual(['invoice_snapshots']);
      let reported: string[] = [];
      expect(
        await createSchemaCheck(api, (m) => {
          reported = m;
        })(),
      ).toEqual({ name: 'schema', status: 'unavailable' });
      expect(reported).toEqual(['invoice_snapshots']);
      expect(expectedRelations()).toContain('invoice_snapshots');
    } finally {
      await admin.query('ALTER TABLE billing.invoice_snapshots_hidden RENAME TO invoice_snapshots');
      await admin.end();
      await api.end();
    }
  });
});
