import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MigrationError, runMigrations } from '../../src/index.js';
import type { TestDatabase } from '../../src/testing/index.js';
import { newTestDatabase } from './helpers.js';

const M01A = '20261202120000_m01a_private_schema';
/** Every migration directory, in apply order. */
const ALL = readdirSync(new URL('../../prisma/migrations/', import.meta.url), {
  withFileTypes: true,
})
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

describe('M01a migration: clean apply (AT-27)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase({ migrate: false });
  });
  afterAll(() => db.drop());

  it('applies every migration to a clean, provisioned database', async () => {
    const result = await runMigrations(db.urls.migrator);
    expect(result.output).toContain(`Applying migration \`${M01A}\``);
    const c = await db.connect('admin');
    try {
      const rows = await c.query<{ migration_name: string; done: boolean; rolled_back: boolean }>(
        `SELECT migration_name, finished_at IS NOT NULL AS done, rolled_back_at IS NOT NULL AS rolled_back
           FROM billing._prisma_migrations ORDER BY migration_name`,
      );
      expect(rows.rows).toEqual(
        ALL.map((migration_name) => ({ migration_name, done: true, rolled_back: false })),
      );
      expect(ALL[0]).toBe(M01A);
    } finally {
      await c.end();
    }
  });

  it('is a no-op when re-applied (forward-only, idempotent deploy)', async () => {
    const result = await runMigrations(db.urls.migrator);
    expect(result.output).toContain('No pending migrations to apply');
  });

  it('keeps the schema and every object in it owned by the migration identity', async () => {
    const c = await db.connect('admin');
    try {
      const schema = await c.query<{ owner: string }>(
        `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'billing'`,
      );
      expect(schema.rows[0]?.owner).toBe('billing_migrator');
      const foreign = await c.query(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'billing' AND pg_get_userbyid(c.relowner) <> 'billing_migrator'`,
      );
      expect(foreign.rows).toEqual([]);
    } finally {
      await c.end();
    }
  });

  it('keeps migration history in the private schema, not public', async () => {
    const c = await db.connect('admin');
    try {
      const rows = await c.query<{ schema: string }>(
        `SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relname = '_prisma_migrations'`,
      );
      expect(rows.rows).toEqual([{ schema: 'billing' }]);
    } finally {
      await c.end();
    }
  });
});

describe('M01a migration: safety', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase({ migrate: false });
  });
  afterAll(() => db.drop());

  it('cannot be run with a runtime identity', async () => {
    for (const role of ['api', 'worker', 'support'] as const) {
      await expect(runMigrations(db.urls[role])).rejects.toBeInstanceOf(MigrationError);
    }
  });

  it('fails loudly, without creating anything, if provisioning was skipped', async () => {
    const admin = await db.connect('admin');
    try {
      await admin.query('DROP SCHEMA billing CASCADE');
    } finally {
      await admin.end();
    }
    const failure = await runMigrations(db.urls.migrator).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MigrationError);
    // Prisma cannot even create its history table without the provisioned schema.
    expect((failure as MigrationError).output).toMatch(/permission denied|billing/);
    const check = await db.connect('admin');
    try {
      const schemas = await check.query(`SELECT 1 FROM pg_namespace WHERE nspname = 'billing'`);
      expect(schemas.rowCount).toBe(0);
    } finally {
      await check.end();
    }
  });

  it('never prints the connection password', async () => {
    const failure = await runMigrations(db.urls.migrator).catch((e: unknown) => e);
    const password = decodeURIComponent(new URL(db.urls.migrator).password);
    expect((failure as MigrationError).output).not.toContain(password);
  });
});
