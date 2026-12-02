import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { BILLING_SCHEMA } from './roles.js';
import { parseDatabaseUrl, redactDatabaseUrl } from './urls.js';

/** Root of the @billing/database package (works from both src/ and dist/). */
export const DATABASE_PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

export interface MigrationResult {
  readonly output: string;
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
  }
}

/**
 * Applies pending migrations with `prisma migrate deploy` (IMP-007 §05): forward-only,
 * never resets, never generates. Must be given the **migration** identity's direct
 * connection (`DIRECT_URL`), never a runtime identity.
 */
export function runMigrations(migrationUrl: string): Promise<MigrationResult> {
  // Prisma keeps its `_prisma_migrations` history table in the URL's `schema`
  // (default: public, where nobody may create objects). Keep it in the private schema.
  const target = parseDatabaseUrl(migrationUrl, 'DIRECT_URL');
  if (!target.searchParams.has('schema')) target.searchParams.set('schema', BILLING_SCHEMA);
  const url = target.toString();
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [prismaCli, 'migrate', 'deploy'],
      {
        cwd: DATABASE_PACKAGE_DIR,
        env: { ...process.env, DIRECT_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        // Prisma may echo connection details; scrub credentials before surfacing.
        const output = `${stdout}${stderr}`.replaceAll(url, redactDatabaseUrl(url));
        if (error) reject(new MigrationError('prisma migrate deploy failed', output));
        else resolve({ output });
      },
    );
  });
}
