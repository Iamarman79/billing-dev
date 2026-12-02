/**
 * Database identities and environment markers (IMP-02; BSD-006 §02 "Ownership and
 * access"; SRS §15 "Use separate runtime/migration accounts").
 *
 * - `migrator` owns the private `billing` schema and every object in it, and is the
 *   only identity that runs migrations (DDL). It is never used by running services.
 * - `api` / `worker` are runtime identities: USAGE on the schema plus per-table
 *   grants listed in `grants.manifest.json`. They can never create, alter or drop.
 * - `support` is a read-only identity for operational support.
 * - Browser/provider roles (Supabase `anon`, `authenticated`) get nothing.
 */
export const BILLING_SCHEMA = 'billing';

export const DB_ROLES = {
  migrator: 'billing_migrator',
  api: 'billing_api',
  worker: 'billing_worker',
  support: 'billing_support',
} as const;

export type DbRoleKey = keyof typeof DB_ROLES;
export type DbRoleName = (typeof DB_ROLES)[DbRoleKey];

export const RUNTIME_ROLES: readonly DbRoleName[] = [
  DB_ROLES.api,
  DB_ROLES.worker,
  DB_ROLES.support,
];

/** Roles a browser or public API gateway may hold (Supabase). Must have no access. */
export const BROWSER_ROLES = ['anon', 'authenticated'] as const;

/**
 * Persistent per-database setting (`ALTER DATABASE … SET billing.environment`)
 * that marks a database as disposable. Destructive tooling (reseed, reset) refuses
 * to run unless it reads `local` or `test` from the server itself, so a wrong
 * connection string can never point those tools at staging or production.
 */
export const ENVIRONMENT_SETTING = 'billing.environment';
export const DISPOSABLE_ENVIRONMENTS = ['local', 'test'] as const;
export type DisposableEnvironment = (typeof DISPOSABLE_ENVIRONMENTS)[number];
