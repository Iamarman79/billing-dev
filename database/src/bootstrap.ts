import type { ClientBase } from 'pg';
import {
  BILLING_SCHEMA,
  DB_ROLES,
  type DbRoleKey,
  type DisposableEnvironment,
  DISPOSABLE_ENVIRONMENTS,
  ENVIRONMENT_SETTING,
} from './roles.js';

export type RolePasswords = Readonly<Record<DbRoleKey, string>>;

export interface BootstrapOptions {
  /** Database to provision (must already exist). */
  readonly database: string;
  /** Marks the database as disposable; only `local` and `test` are supported here. */
  readonly environment: DisposableEnvironment;
  readonly passwords: RolePasswords;
}

/**
 * Privileged, idempotent provisioning for **local and test** databases (IMP-02).
 * Must run as a superuser or an admin with CREATEROLE on the target database.
 *
 * Creates the four billing roles, grants them CONNECT, creates the private
 * `billing` schema owned by the migrator, and writes the disposable-environment
 * marker. Everything inside the schema (privileges, tables) is defined by
 * migrations, so the same migrations run unchanged on staging/production, where
 * provisioning is done by an operator following the runbook
 * (docs/runbooks/database-provisioning.md).
 */
export async function bootstrapDatabase(
  admin: ClientBase,
  options: BootstrapOptions,
): Promise<void> {
  if (!(DISPOSABLE_ENVIRONMENTS as readonly string[]).includes(options.environment)) {
    throw new Error('bootstrapDatabase only provisions local or test databases');
  }
  const current = await admin.query<{ db: string }>('SELECT current_database() AS db');
  if (current.rows[0]?.db !== options.database) {
    throw new Error('bootstrapDatabase must be connected to the database it provisions');
  }

  const ident = (name: string) => admin.escapeIdentifier(name);
  const literal = (value: string) => admin.escapeLiteral(value);
  const db = ident(options.database);

  for (const key of Object.keys(DB_ROLES) as DbRoleKey[]) {
    const role = DB_ROLES[key];
    const password = options.passwords[key];
    if (password.length < 16) throw new Error(`password for ${role} is too short`);
    const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    // Least privilege: no superuser, role/database creation, replication or RLS bypass.
    const attributes =
      'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT';
    await admin.query(
      `${exists.rowCount === 0 ? 'CREATE' : 'ALTER'} ROLE ${ident(role)} WITH ${attributes} PASSWORD ${literal(password)}`,
    );
    await admin.query(`GRANT CONNECT ON DATABASE ${db} TO ${ident(role)}`);
  }

  // PostgreSQL 15+ already denies this; repeat it explicitly so no role can create
  // objects in `public` regardless of server version or prior configuration.
  await admin.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');

  const schema = await admin.query<{ owner: string }>(
    `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1`,
    [BILLING_SCHEMA],
  );
  const existingOwner = schema.rows[0]?.owner;
  if (existingOwner === undefined) {
    await admin.query(
      `CREATE SCHEMA ${ident(BILLING_SCHEMA)} AUTHORIZATION ${ident(DB_ROLES.migrator)}`,
    );
  } else if (existingOwner !== DB_ROLES.migrator) {
    throw new Error(
      `schema ${BILLING_SCHEMA} is owned by an unexpected role; refusing to continue`,
    );
  }

  // Defense in depth for the read-only support identity (grants remain the control).
  await admin.query(
    `ALTER ROLE ${ident(DB_ROLES.support)} IN DATABASE ${db} SET default_transaction_read_only = on`,
  );

  await admin.query(
    `ALTER DATABASE ${db} SET ${ENVIRONMENT_SETTING} = ${literal(options.environment)}`,
  );
}
