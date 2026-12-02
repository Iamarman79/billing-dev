import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BROWSER_ROLES, DB_ROLES, runMigrations } from '../../src/index.js';
import type { TestDatabase } from '../../src/testing/index.js';
import { DENIED, newTestDatabase, sqlState } from './helpers.js';

const RUNTIME = ['api', 'worker', 'support'] as const;

interface Manifest {
  schemaUsage: string[];
  relations: Record<string, Record<string, string[]>>;
  columns?: Record<string, Record<string, Record<string, string[]>>>;
}
const manifest = JSON.parse(
  readFileSync(new URL('../../grants.manifest.json', import.meta.url), 'utf8'),
) as Manifest;

describe('runtime identities cannot change the schema (IMP-02 "runtime cannot DDL"; AT-22)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase();
    // A table created the normal way (by the migrator) to probe ALTER/DROP/DML.
    const migrator = await db.connect('migrator');
    try {
      await migrator.query('CREATE TABLE billing.privilege_probe (id int PRIMARY KEY)');
      await migrator.query(
        'CREATE FUNCTION billing.probe_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
      );
    } finally {
      await migrator.end();
    }
  });
  afterAll(() => db.drop());

  for (const role of RUNTIME) {
    describe(DB_ROLES[role], () => {
      let client: pg.Client;
      beforeAll(async () => {
        client = await db.connect(role);
        // Read-only sessions are only defense in depth for `support` and can be
        // switched off by the session itself; prove the grants hold without them.
        if (role === 'support') await client.query('SET default_transaction_read_only = off');
      });
      afterAll(() => client.end());

      it('cannot create tables, functions or schemas anywhere', async () => {
        expect(await sqlState(client, 'CREATE TABLE billing.x (id int)')).toBe(DENIED);
        expect(await sqlState(client, 'CREATE TABLE public.x (id int)')).toBe(DENIED);
        expect(await sqlState(client, 'CREATE VIEW billing.v AS SELECT 1')).toBe(DENIED);
        expect(
          await sqlState(
            client,
            'CREATE FUNCTION billing.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
          ),
        ).toBe(DENIED);
        expect(await sqlState(client, 'CREATE SCHEMA rogue')).toBe(DENIED);
      });

      it('cannot alter, drop or truncate existing objects', async () => {
        expect(await sqlState(client, 'ALTER TABLE billing.privilege_probe ADD COLUMN x int')).toBe(
          DENIED,
        );
        expect(await sqlState(client, 'DROP TABLE billing.privilege_probe')).toBe(DENIED);
        expect(await sqlState(client, 'TRUNCATE billing.privilege_probe')).toBe(DENIED);
        expect(await sqlState(client, 'DROP SCHEMA billing CASCADE')).toBe(DENIED);
      });

      it('has no data access to tables unless explicitly granted', async () => {
        expect(await sqlState(client, 'SELECT * FROM billing.privilege_probe')).toBe(DENIED);
        expect(await sqlState(client, 'INSERT INTO billing.privilege_probe VALUES (1)')).toBe(
          DENIED,
        );
        expect(await sqlState(client, 'SELECT * FROM billing._prisma_migrations')).toBe(DENIED);
        expect(await sqlState(client, 'DELETE FROM billing._prisma_migrations')).toBe(DENIED);
      });

      it('cannot execute functions unless explicitly granted', async () => {
        expect(await sqlState(client, 'SELECT billing.probe_fn()')).toBe(DENIED);
      });

      it('cannot escalate by changing its own role attributes', async () => {
        expect(await sqlState(client, `ALTER ROLE ${DB_ROLES[role]} CREATEDB`)).toBe(DENIED);
        expect(await sqlState(client, `SET ROLE ${DB_ROLES.migrator}`)).toBe(DENIED);
      });
    });
  }

  it('gives the support identity read-only sessions by default', async () => {
    const support = await db.connect('support');
    try {
      const r = await support.query<{ default_transaction_read_only: string }>(
        'SHOW default_transaction_read_only',
      );
      expect(r.rows[0]?.default_transaction_read_only).toBe('on');
    } finally {
      await support.end();
    }
  });

  it('provisions every billing role without superuser, role/db creation, replication or RLS bypass', async () => {
    const admin = await db.connect('admin');
    try {
      const r = await admin.query<{ rolname: string; risky: boolean }>(
        `SELECT rolname, (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AS risky
           FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
        [Object.values(DB_ROLES)],
      );
      expect(r.rows).toHaveLength(4);
      expect(r.rows.every((row) => !row.risky)).toBe(true);
    } finally {
      await admin.end();
    }
  });
});

describe('browser roles are denied (Supabase anon/authenticated; AT-22)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase({ migrate: false });
    const admin = await db.connect('admin');
    try {
      for (const role of BROWSER_ROLES) {
        const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
        if (exists.rowCount === 0) await admin.query(`CREATE ROLE ${role} NOLOGIN`);
      }
      // Simulate a pre-existing misconfiguration that the migration must undo.
      await admin.query('GRANT USAGE ON SCHEMA billing TO anon, authenticated');
    } finally {
      await admin.end();
    }
    await runMigrations(db.urls.migrator);
  });
  afterAll(() => db.drop());

  it('revokes any schema access from browser roles', async () => {
    const admin = await db.connect('admin');
    try {
      for (const role of BROWSER_ROLES) {
        const r = await admin.query<{ usage: boolean; create: boolean }>(
          `SELECT has_schema_privilege($1, 'billing', 'USAGE') AS usage,
                  has_schema_privilege($1, 'billing', 'CREATE') AS create`,
          [role],
        );
        expect(r.rows[0]).toEqual({ usage: false, create: false });
      }
    } finally {
      await admin.end();
    }
  });
});

describe('privileges match the reviewed grants manifest (SR-X01/X03)', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await newTestDatabase();
  });
  afterAll(() => db.drop());

  it('grants schema USAGE to exactly the runtime and support identities', async () => {
    const admin = await db.connect('admin');
    try {
      const r = await admin.query<{ grantee: string; privilege_type: string }>(
        `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
                a.privilege_type
           FROM pg_namespace n, aclexplode(n.nspacl) a
          WHERE n.nspname = 'billing' AND a.grantee <> n.nspowner
          ORDER BY 1, 2`,
      );
      expect(r.rows).toEqual(
        [...manifest.schemaUsage].sort().map((grantee) => ({ grantee, privilege_type: 'USAGE' })),
      );
    } finally {
      await admin.end();
    }
  });

  it('grants no relation privileges beyond those listed in grants.manifest.json', async () => {
    const admin = await db.connect('admin');
    try {
      const r = await admin.query<{ relation: string; grantee: string; privilege_type: string }>(
        `SELECT c.relname AS relation,
                CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
                a.privilege_type
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace,
                aclexplode(c.relacl) a
          WHERE n.nspname = 'billing' AND a.grantee <> c.relowner
          ORDER BY 1, 2, 3`,
      );
      const actual: Record<string, Record<string, string[]>> = {};
      for (const row of r.rows) {
        ((actual[row.relation] ??= {})[row.grantee] ??= []).push(row.privilege_type);
      }
      expect(actual).toEqual(manifest.relations);
    } finally {
      await admin.end();
    }
  });

  it('grants no column privileges beyond those listed in grants.manifest.json', async () => {
    const admin = await db.connect('admin');
    try {
      const r = await admin.query<{
        relation: string;
        grantee: string;
        privilege_type: string;
        column: string;
      }>(
        `SELECT c.relname AS relation,
                CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
                a.privilege_type, att.attname AS column
           FROM pg_attribute att
           JOIN pg_class c ON c.oid = att.attrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace,
                aclexplode(att.attacl) a
          WHERE n.nspname = 'billing' AND att.attacl IS NOT NULL AND a.grantee <> c.relowner
          ORDER BY 1, 2, 3, 4`,
      );
      const actual: Record<string, Record<string, Record<string, string[]>>> = {};
      for (const row of r.rows) {
        (((actual[row.relation] ??= {})[row.grantee] ??= {})[row.privilege_type] ??= []).push(
          row.column,
        );
      }
      expect(actual).toEqual(manifest.columns ?? {});
    } finally {
      await admin.end();
    }
  });
});
