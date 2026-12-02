import type { HealthCheckResult } from '@billing/shared';
import type pg from 'pg';
import { DatabaseConfigError } from './urls.js';
import { ENVIRONMENT_SETTING } from './roles.js';
import { errorCode } from './runtime.js';

/**
 * Environment separation (IMP-05; TR-13 "separate dev/staging/prod"; AT-25/27).
 *
 * Every deployed process declares APP_ENV, and every database carries the persistent
 * marker `billing.environment` (set at provisioning). Services report not-ready, and
 * deploy migrations refuse to run, unless the two match: a staging service or pipeline
 * pointed at the production database (or vice versa) cannot serve traffic or change it.
 */
export const APP_ENVIRONMENTS = ['local', 'test', 'staging', 'production'] as const;
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

/**
 * Reads APP_ENV. Production processes (NODE_ENV=production) must state `staging` or
 * `production` explicitly; development defaults to `local`.
 */
export function parseAppEnvironment(env: NodeJS.ProcessEnv): AppEnvironment {
  const raw = env.APP_ENV?.trim();
  const production = env.NODE_ENV === 'production';
  if (raw === undefined || raw === '') {
    if (production)
      throw new DatabaseConfigError('APP_ENV (staging|production) is required in production');
    return 'local';
  }
  if (!(APP_ENVIRONMENTS as readonly string[]).includes(raw)) {
    throw new DatabaseConfigError(`APP_ENV must be one of ${APP_ENVIRONMENTS.join(', ')}`);
  }
  const value = raw as AppEnvironment;
  if (production && (value === 'local' || value === 'test')) {
    throw new DatabaseConfigError('APP_ENV must be staging or production when NODE_ENV=production');
  }
  if (!production && (value === 'staging' || value === 'production')) {
    throw new DatabaseConfigError('APP_ENV staging/production requires NODE_ENV=production');
  }
  return value;
}

/** The marker as the database reports it for a new session (null when unset). */
export async function databaseEnvironment(
  client: Pick<pg.ClientBase, 'query'>,
): Promise<string | null> {
  const result = await client.query<{ env: string | null }>(
    `SELECT NULLIF(current_setting('${ENVIRONMENT_SETTING}', true), '') AS env`,
  );
  return result.rows[0]?.env ?? null;
}

/**
 * Readiness check `environment`: ok only if the database marker equals APP_ENV.
 * On mismatch reports `unavailable` and passes the code ENVIRONMENT_MISMATCH (never the
 * values) to `onFailure`.
 */
export function createEnvironmentCheck(
  pool: Pick<pg.Pool, 'query'>,
  expected: AppEnvironment,
  options: { onFailure?: (code: string) => void } = {},
): () => Promise<HealthCheckResult> {
  return async () => {
    try {
      const actual = await databaseEnvironment(pool);
      if (actual === expected) return { name: 'environment', status: 'ok' };
      options.onFailure?.('ENVIRONMENT_MISMATCH');
    } catch (error) {
      options.onFailure?.(errorCode(error));
    }
    return { name: 'environment', status: 'unavailable' };
  };
}
