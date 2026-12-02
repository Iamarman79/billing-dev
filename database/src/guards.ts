import type { ClientBase } from 'pg';
import { DISPOSABLE_ENVIRONMENTS, ENVIRONMENT_SETTING } from './roles.js';

export class UnsafeDatabaseError extends Error {
  override readonly name = 'UnsafeDatabaseError';
}

/**
 * Reads the persistent `billing.environment` marker stored on the database itself
 * (pg_db_role_setting), not the session value, which any session could `SET`.
 */
export async function readEnvironmentMarker(client: ClientBase): Promise<string | undefined> {
  const result = await client.query<{ setconfig: string[] | null }>(
    `SELECT s.setconfig
       FROM pg_db_role_setting s
       JOIN pg_database d ON d.oid = s.setdatabase
      WHERE d.datname = current_database() AND s.setrole = 0`,
  );
  const prefix = `${ENVIRONMENT_SETTING}=`;
  for (const entry of result.rows[0]?.setconfig ?? []) {
    if (entry.startsWith(prefix)) return entry.slice(prefix.length);
  }
  return undefined;
}

/**
 * Guard for destructive or fixture tooling (reseed, reset). Passes only when the
 * server marks the database as `local` or `test` and the process is not running
 * in production. Never relax this to "make a command work".
 */
export async function assertDisposableDatabase(
  client: ClientBase,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (env.NODE_ENV === 'production') {
    throw new UnsafeDatabaseError('refusing to run fixture tooling with NODE_ENV=production');
  }
  const marker = await readEnvironmentMarker(client);
  if (marker === undefined || !(DISPOSABLE_ENVIRONMENTS as readonly string[]).includes(marker)) {
    throw new UnsafeDatabaseError(
      `refusing to run: database is not marked as a local/test database (${ENVIRONMENT_SETTING}=${marker ?? 'unset'})`,
    );
  }
  return marker;
}
