/**
 * Local development database commands (IMP-02). LOCAL MACHINE ONLY.
 *
 *   pnpm db:up            create/start the local PostgreSQL 17, provision, migrate
 *   pnpm db:down          stop it
 *   pnpm db:status        show state (no secrets)
 *   pnpm db:migrate:dev   apply pending migrations (local/test databases only)
 *   pnpm db:seed:test     apply synthetic fixtures (local/test databases only)
 *   pnpm db:reset:local   drop and rebuild the local database (local cluster only)
 *
 * Data and generated credentials live in <repo>/.local (git-ignored, mode 0700/0600).
 * Services pick up connection strings from .local/db.env.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { bootstrapDatabase, type RolePasswords } from './bootstrap.js';
import { assertDisposableDatabase, readEnvironmentMarker } from './guards.js';
import { DATABASE_PACKAGE_DIR, runMigrations } from './migrate.js';
import { pendingMigrations } from './schema-check.js';
import { DB_ROLES } from './roles.js';
import { seedSyntheticData } from './seed.js';
import { resolvePostgresBin, startPostgresCluster } from './testing/postgres-server.js';
import { redactDatabaseUrl, withCredentials } from './urls.js';

const run = promisify(execFile);
const REPO_ROOT = resolve(DATABASE_PACKAGE_DIR, '..');
const LOCAL_DIR = join(REPO_ROOT, '.local');
const CLUSTER_DIR = join(LOCAL_DIR, 'postgres');
const CREDENTIALS_FILE = join(LOCAL_DIR, 'db-credentials.json');
const ENV_FILE = join(LOCAL_DIR, 'db.env');
const DATABASE = 'billing_dev';
const PORT = Number(process.env.LOCAL_DB_PORT ?? 54329);

interface Credentials {
  readonly superuser: string;
  readonly roles: RolePasswords;
  /** Local-only application key for field encryption (IMP-08 bank accounts). */
  readonly dataEncryptionKey?: string;
}

const say = (line = '') => process.stdout.write(`${line}\n`);

async function loadOrCreateCredentials(): Promise<Credentials> {
  if (existsSync(CREDENTIALS_FILE)) {
    const existing = JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8')) as Credentials;
    if (existing.dataEncryptionKey !== undefined) return existing;
    // Older local setups: add the encryption key once and keep it.
    const upgraded = { ...existing, dataEncryptionKey: randomBytes(32).toString('base64') };
    await writeFile(CREDENTIALS_FILE, `${JSON.stringify(upgraded, null, 2)}\n`, { mode: 0o600 });
    return upgraded;
  }
  const make = () => randomBytes(24).toString('base64url');
  const credentials: Credentials = {
    superuser: make(),
    roles: { migrator: make(), api: make(), worker: make(), support: make() },
    dataEncryptionKey: randomBytes(32).toString('base64'),
  };
  await mkdir(LOCAL_DIR, { recursive: true, mode: 0o700 });
  await writeFile(CREDENTIALS_FILE, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  return credentials;
}

function adminUrl(credentials: Credentials, database = 'postgres'): string {
  return `postgresql://postgres:${encodeURIComponent(credentials.superuser)}@127.0.0.1:${String(PORT)}/${database}`;
}

function roleUrls(credentials: Credentials) {
  const base = adminUrl(credentials, DATABASE);
  return {
    DATABASE_URL: withCredentials(base, DB_ROLES.api, credentials.roles.api),
    WORKER_DATABASE_URL: withCredentials(base, DB_ROLES.worker, credentials.roles.worker),
    DIRECT_URL: withCredentials(base, DB_ROLES.migrator, credentials.roles.migrator),
    SUPPORT_DATABASE_URL: withCredentials(base, DB_ROLES.support, credentials.roles.support),
  };
}

async function isRunning(): Promise<boolean> {
  if (!existsSync(join(CLUSTER_DIR, 'data', 'PG_VERSION'))) return false;
  const bin = await resolvePostgresBin();
  try {
    await run(join(bin, 'pg_ctl'), ['-D', join(CLUSTER_DIR, 'data'), 'status']);
    return true;
  } catch {
    return false;
  }
}

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function provisionAndMigrate(credentials: Credentials): Promise<void> {
  await withClient(adminUrl(credentials), async (c) => {
    const exists = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
    if (exists.rowCount === 0) await c.query(`CREATE DATABASE ${c.escapeIdentifier(DATABASE)}`);
  });
  await withClient(adminUrl(credentials, DATABASE), (c) =>
    bootstrapDatabase(c, {
      database: DATABASE,
      environment: 'local',
      passwords: credentials.roles,
    }),
  );
  const urls = roleUrls(credentials);
  const result = await runMigrations(urls.DIRECT_URL);
  const applied = result.output.match(/Applying migration `[^`]+`/g) ?? [];
  // Never report "up to date" on trust: compare with what the database recorded.
  const pending = await withClient(urls.DIRECT_URL, (c) => pendingMigrations(c));
  if (pending.length > 0) {
    throw new Error(
      `migrations still pending after deploy: ${pending.join(', ')}. Prisma said:\n${result.output}`,
    );
  }
  say(
    applied.length > 0
      ? `  migrations applied: ${String(applied.length)}`
      : '  migrations: up to date',
  );
  const lines = [
    '# Generated by `pnpm db:up` for the LOCAL development database only. Never commit.',
    '# API and worker load this file automatically in dev/start; real env vars win.',
    ...Object.entries(urls).map(([k, v]) => `${k}=${v}`),
    '# Local field-encryption key (bank account numbers). Losing it makes stored numbers unreadable.',
    `DATA_ENCRYPTION_KEY=${credentials.dataEncryptionKey ?? ''}`,
  ];
  await writeFile(ENV_FILE, `${lines.join('\n')}\n`, { mode: 0o600 });
  await chmod(ENV_FILE, 0o600);
}

async function up(): Promise<void> {
  const credentials = await loadOrCreateCredentials();
  if (await isRunning()) {
    say(`Local database already running on 127.0.0.1:${String(PORT)}.`);
  } else {
    await mkdir(CLUSTER_DIR, { recursive: true, mode: 0o700 });
    const server = await startPostgresCluster({
      dir: CLUSTER_DIR,
      port: PORT,
      superuserPassword: credentials.superuser,
    });
    say(`Started ${server.version} on 127.0.0.1:${String(PORT)} (data: .local/postgres).`);
  }
  await provisionAndMigrate(credentials);
  say(`  database: ${DATABASE} (marked "local")`);
  say(`  API connects as:    ${redactDatabaseUrl(roleUrls(credentials).DATABASE_URL)}`);
  say(`  Worker connects as: ${redactDatabaseUrl(roleUrls(credentials).WORKER_DATABASE_URL)}`);
  say('  Connection settings written to .local/db.env (restart `pnpm dev` to pick them up).');
}

async function down(): Promise<void> {
  if (!(await isRunning())) {
    say('Local database is not running.');
    return;
  }
  const bin = await resolvePostgresBin();
  await run(join(bin, 'pg_ctl'), ['-D', join(CLUSTER_DIR, 'data'), '-m', 'fast', '-w', 'stop']);
  say('Local database stopped. Data is kept in .local/postgres (run `pnpm db:up` to start again).');
}

async function status(): Promise<void> {
  if (!(await isRunning())) {
    say('Local database: not running (start it with `pnpm db:up`).');
    return;
  }
  const credentials = await loadOrCreateCredentials();
  await withClient(roleUrls(credentials).DIRECT_URL, async (c) => {
    const version = await c.query<{ v: string }>("SELECT current_setting('server_version') AS v");
    const migrations = await c.query<{ name: string }>(
      `SELECT migration_name AS name FROM billing._prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
    );
    say(
      `Local database: running, PostgreSQL ${version.rows[0]?.v ?? '?'} on 127.0.0.1:${String(PORT)}`,
    );
    say(`  database: ${DATABASE}, marker: ${(await readEnvironmentMarker(c)) ?? 'unset'}`);
    say(`  applied migrations (${String(migrations.rowCount ?? 0)}):`);
    for (const m of migrations.rows) say(`    - ${m.name}`);
  });
}

function migrationUrlFromEnv(credentials?: Credentials): string {
  const fromEnv = process.env.DIRECT_URL;
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  if (credentials !== undefined) return roleUrls(credentials).DIRECT_URL;
  throw new Error('DIRECT_URL is not set and no local database exists (run `pnpm db:up`).');
}

async function migrate(): Promise<void> {
  const url = migrationUrlFromEnv(
    existsSync(CREDENTIALS_FILE) ? await loadOrCreateCredentials() : undefined,
  );
  const marker = await withClient(url, (c) => assertDisposableDatabase(c));
  const result = await runMigrations(url);
  const applied = result.output.match(/Applying migration `[^`]+`/g) ?? [];
  // Never report "up to date" on trust: compare with what the database recorded.
  const pending = await withClient(url, (c) => pendingMigrations(c));
  if (pending.length > 0) {
    throw new Error(
      `migrations still pending after deploy: ${pending.join(', ')}. Prisma said:\n${result.output}`,
    );
  }
  say(
    `Migrations on ${redactDatabaseUrl(url)} (${marker}): ${applied.length > 0 ? applied.join(', ') : 'up to date'}`,
  );
}

async function seed(): Promise<void> {
  const url = migrationUrlFromEnv(
    existsSync(CREDENTIALS_FILE) ? await loadOrCreateCredentials() : undefined,
  );
  const result = await withClient(url, (c) => seedSyntheticData(c));
  say(
    `Synthetic seed on ${redactDatabaseUrl(url)} (${result.environment}): ` +
      (result.applied.length > 0
        ? result.applied.join(', ')
        : 'no fixture sets yet (first fixtures arrive with M01b, IMP-06/08)'),
  );
}

async function reset(): Promise<void> {
  if (!(await isRunning())) throw new Error('Local database is not running (run `pnpm db:up`).');
  const credentials = await loadOrCreateCredentials();
  await withClient(adminUrl(credentials, DATABASE), (c) => assertDisposableDatabase(c));
  await withClient(adminUrl(credentials), (c) =>
    c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(DATABASE)} WITH (FORCE)`),
  );
  say(`Dropped local database ${DATABASE}; rebuilding…`);
  await provisionAndMigrate(credentials);
  await seed();
}

/**
 * Backup and restore rehearsal (IMP-24; IMP-007 §10 "restore rehearsal"): dumps the local
 * database, restores the dump into a throwaway database, verifies schema, row counts and
 * ledger/lifecycle invariants there, then drops the copy. The backup file is kept in
 * .local/backups (git-ignored, owner-only).
 */
async function backupCheck(): Promise<void> {
  const credentials = await loadOrCreateCredentials();
  if (!(await isRunning())) throw new Error('the local database is not running (run `pnpm db:up`)');
  const bin = await resolvePostgresBin();
  const dir = join(LOCAL_DIR, 'backups');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${DATABASE}-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
  const exec = promisify(execFile);
  await exec(join(bin, 'pg_dump'), [
    '--format=custom',
    `--file=${file}`,
    `--dbname=${adminUrl(credentials, DATABASE)}`,
  ]);
  await chmod(file, 0o600);
  say(`Backup written: ${file}`);

  const copy = 'billing_restore_check';
  await withClient(adminUrl(credentials), async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(copy)} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${c.escapeIdentifier(copy)}`);
  });
  try {
    await exec(join(bin, 'pg_restore'), [
      '--exit-on-error',
      `--dbname=${adminUrl(credentials, copy)}`,
      file,
    ]);
    const count = async (url: string, table: string) =>
      withClient(url, async (c) =>
        Number(
          (await c.query<{ n: string }>(`SELECT count(*) AS n FROM billing.${table}`)).rows[0]?.n,
        ),
      );
    const tables = [
      'users',
      'clients',
      'services',
      'invoices',
      'invoice_items',
      'invoice_snapshots',
      'document_numbers',
      'payments',
      'payment_allocations',
      'credit_notes',
      'credit_applications',
      'audit_logs',
    ];
    const problems: string[] = [];
    const exists = async (t: string): Promise<boolean> =>
      withClient(adminUrl(credentials, DATABASE), async (c) => {
        const r = await c.query<{ r: string | null }>('SELECT to_regclass($1)::text AS r', [
          `billing.${t}`,
        ]);
        return (r.rows[0]?.r ?? null) !== null;
      });
    for (const t of tables) {
      if (!(await exists(t))) continue; // an original that is behind the code lacks newer tables
      const [a, b] = [
        await count(adminUrl(credentials, DATABASE), t),
        await count(adminUrl(credentials, copy), t),
      ];
      if (a !== b) problems.push(`${t}: ${String(a)} rows in the original, ${String(b)} restored`);
    }
    // The copy must hold exactly the original's migration history. An original that is
    // merely behind the code is reported, not failed (`pnpm db:up` fixes that).
    const history = async (database: string) =>
      withClient(adminUrl(credentials, database), async (c) =>
        (
          await c.query<{ migration_name: string }>(
            `SELECT migration_name FROM billing._prisma_migrations
              WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
          )
        ).rows
          .map((r) => r.migration_name)
          .join(','),
      );
    if ((await history(DATABASE)) !== (await history(copy)))
      problems.push('migration history differs between the original and the restore');
    const behind = await withClient(adminUrl(credentials, DATABASE), (c) => pendingMigrations(c));
    if (behind.length > 0)
      say(`Note: the original is behind the code (${behind.join(', ')}); run \`pnpm db:up\`.`);
    await withClient(adminUrl(credentials, copy), async (c) => {
      const checks: [string, string][] = [
        [
          'invoices paid beyond their total',
          'SELECT count(*) AS n FROM billing.invoice_balances WHERE balance < 0',
        ],
        [
          'over-allocated payments',
          'SELECT count(*) AS n FROM billing.payment_balances WHERE allocated > amount OR allocated < 0 OR (reversed AND allocated <> 0)',
        ],
        [
          'issued invoices without number or snapshot',
          `SELECT count(*) AS n FROM billing.invoices i WHERE i.state IN ('ISSUED', 'STATUTORY_PENDING')
           AND (NOT EXISTS (SELECT 1 FROM billing.invoice_snapshots s WHERE s.invoice_id = i.id) OR NOT EXISTS (SELECT 1 FROM billing.document_numbers d WHERE d.invoice_id = i.id))`,
        ],
        [
          'snapshots whose totals do not add up',
          'SELECT count(*) AS n FROM billing.invoice_snapshots WHERE total <> taxable + tax_total + rounding',
        ],
      ];
      for (const [label, sql] of checks) {
        const n = Number((await c.query<{ n: string }>(sql)).rows[0]?.n);
        if (n > 0) problems.push(`${label}: ${String(n)}`);
      }
    });
    if (problems.length > 0)
      throw new Error(`restore check FAILED:\n  - ${problems.join('\n  - ')}`);
    say(
      `Restore check passed: ${String(tables.length)} tables match, ledger and lifecycle invariants hold.`,
    );
  } finally {
    await withClient(adminUrl(credentials), (c) =>
      c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(copy)} WITH (FORCE)`),
    );
  }
}

const commands: Record<string, () => Promise<void>> = {
  up,
  down,
  status,
  migrate,
  seed,
  reset,
  'backup-check': backupCheck,
};
const name = process.argv[2] ?? '';
const command = commands[name];
if (command === undefined) {
  say(`Usage: cli.ts <${Object.keys(commands).join('|')}>`);
  process.exitCode = 2;
} else {
  try {
    await command();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const output =
      typeof error === 'object' && error !== null && 'output' in error ? String(error.output) : '';
    process.stderr.write(`db:${name} failed: ${message}\n${output}`);
    process.exitCode = 1;
  }
}
