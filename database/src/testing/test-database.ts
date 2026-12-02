import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { bootstrapDatabase, type RolePasswords } from '../bootstrap.js';
import { runMigrations } from '../migrate.js';
import { DB_ROLES, type DbRoleKey } from '../roles.js';
import { withCredentials } from '../urls.js';

export interface TestDatabase {
  readonly name: string;
  /** Connection URLs per identity, plus the superuser `admin` URL. */
  readonly urls: Readonly<Record<DbRoleKey | 'admin', string>>;
  /** Opens a client as the given identity; caller must `end()` it. */
  connect(as: DbRoleKey | 'admin'): Promise<pg.Client>;
  drop(): Promise<void>;
}

export function randomPasswords(): RolePasswords {
  const make = () => randomBytes(24).toString('base64url');
  return { migrator: make(), api: make(), worker: make(), support: make() };
}

/**
 * Creates an isolated, uniquely named database on the given server, provisions the
 * billing roles and marks it `test`. With `migrate: true` (default) applies all
 * migrations as the migrator. Roles are cluster-wide, so test files using a shared
 * server must run sequentially (the integration project disables file parallelism).
 */
export async function createTestDatabase(
  adminUrl: (database?: string) => string,
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const name = `billing_t_${randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: adminUrl('postgres') });
  await root.connect();
  try {
    // Roles are cluster-wide: provisioning a test database resets the billing roles'
    // passwords. Refuse servers that also host a non-test billing database (e.g. the
    // local development database), so tests can never break or touch them.
    const others = await root.query<{ datname: string }>(
      `SELECT d.datname FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
        WHERE s.setrole = 0 AND EXISTS (
          SELECT 1 FROM unnest(s.setconfig) c WHERE c LIKE 'billing.environment=%' AND c <> 'billing.environment=test')`,
    );
    if ((others.rowCount ?? 0) > 0) {
      throw new Error(
        'refusing to create a test database on a server that hosts a non-test billing database ' +
          '(role passwords are server-wide). Use a dedicated test server.',
      );
    }
    await root.query(`CREATE DATABASE ${root.escapeIdentifier(name)}`);
  } finally {
    await root.end();
  }

  const passwords = randomPasswords();
  const admin = new pg.Client({ connectionString: adminUrl(name) });
  await admin.connect();
  try {
    await bootstrapDatabase(admin, { database: name, environment: 'test', passwords });
  } finally {
    await admin.end();
  }

  const base = adminUrl(name);
  const urls = {
    admin: base,
    migrator: withCredentials(base, DB_ROLES.migrator, passwords.migrator),
    api: withCredentials(base, DB_ROLES.api, passwords.api),
    worker: withCredentials(base, DB_ROLES.worker, passwords.worker),
    support: withCredentials(base, DB_ROLES.support, passwords.support),
  };

  if (options.migrate !== false) await runMigrations(urls.migrator);

  return {
    name,
    urls,
    async connect(as) {
      const client = new pg.Client({ connectionString: urls[as] });
      await client.connect();
      return client;
    },
    async drop() {
      const client = new pg.Client({ connectionString: adminUrl('postgres') });
      await client.connect();
      try {
        await client.query(`DROP DATABASE IF EXISTS ${client.escapeIdentifier(name)} WITH (FORCE)`);
      } finally {
        await client.end();
      }
    },
  };
}
