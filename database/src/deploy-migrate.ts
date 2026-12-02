/**
 * Deploy-time migration (IMP-05): `node database/dist/deploy-migrate.js`, run by the
 * CI/CD pipeline or Render's pre-deploy command for staging/production.
 *
 * Refuses to run unless the target database's `billing.environment` marker equals
 * APP_ENV, so a staging pipeline can never migrate the production database (and vice
 * versa). Forward-only `prisma migrate deploy`; never resets or seeds.
 */
import pg from 'pg';
import { databaseEnvironment, parseAppEnvironment } from './environment.js';
import { runMigrations } from './migrate.js';
import { redactDatabaseUrl } from './urls.js';

export async function deployMigrations(env: NodeJS.ProcessEnv): Promise<string> {
  const url = env.DIRECT_URL?.trim() ?? '';
  if (url === '') throw new Error('DIRECT_URL (migration identity) is required');
  const expected = parseAppEnvironment(env);
  const client = new pg.Client({ connectionString: url, application_name: 'billing-migrate' });
  await client.connect();
  let actual: string | null;
  try {
    actual = await databaseEnvironment(client);
  } finally {
    await client.end();
  }
  if (actual !== expected) {
    throw new Error(
      `refusing to migrate: database is marked "${actual ?? 'unset'}" but APP_ENV is "${expected}"`,
    );
  }
  const result = await runMigrations(url);
  const applied = result.output.match(/Applying migration `[^`]+`/g) ?? [];
  return `Migrations on ${redactDatabaseUrl(url)} (${expected}): ${applied.length > 0 ? applied.join(', ') : 'up to date'}`;
}

// Executed directly (not when imported by tests).
if (import.meta.main) {
  deployMigrations(process.env).then(
    (summary) => {
      process.stdout.write(`${summary}\n`);
    },
    (error: unknown) => {
      process.stderr.write(
        `deploy-migrate failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      const output =
        typeof error === 'object' && error !== null && 'output' in error
          ? String(error.output)
          : '';
      process.stderr.write(output);
      process.exitCode = 1;
    },
  );
}
