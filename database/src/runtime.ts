import type { HealthCheckResult } from '@billing/shared';
import pg from 'pg';
import { assertTlsForRemote } from './urls.js';

export interface RuntimePoolOptions {
  readonly url: string;
  /** Visible in pg_stat_activity, e.g. "billing-api". */
  readonly applicationName: string;
  readonly production: boolean;
  /** Name of the environment variable, for error messages. */
  readonly variableName: string;
  readonly max?: number;
  /** Called for errors on idle clients (otherwise they would crash the process). */
  readonly onIdleError?: (code: string) => void;
}

/**
 * Connection pool for a **runtime** identity (billing_api / billing_worker).
 * Small, bounded and with server-side timeouts so a stuck query or an abandoned
 * transaction cannot hold locks indefinitely (BSD-006 §02 "monitor … transaction
 * duration"; budget connections below provider limits).
 */
export function createRuntimePool(options: RuntimePoolOptions): pg.Pool {
  assertTlsForRemote(options.url, { production: options.production, name: options.variableName });
  const pool = new pg.Pool({
    connectionString: options.url,
    application_name: options.applicationName,
    max: options.max ?? 5,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 15_000,
  });
  pool.on('error', (error) => {
    options.onIdleError?.(errorCode(error));
  });
  return pool;
}

/** A stable, non-sensitive identifier for a database error (SQLSTATE or errno). */
export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/i.test(code)) return code;
  }
  return 'UNKNOWN';
}

export interface DatabaseCheckOptions {
  readonly timeoutMs?: number;
  /** Receives only a non-sensitive error code (never the message, which may name hosts). */
  readonly onFailure?: (code: string) => void;
}

/**
 * Readiness check: `SELECT 1` through the runtime pool within a time budget.
 * Reports only `ok` / `unavailable`; never error text, host names or credentials.
 */
export function createDatabaseCheck(
  pool: Pick<pg.Pool, 'query'>,
  options: DatabaseCheckOptions = {},
): () => Promise<HealthCheckResult> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(Object.assign(new Error('timeout'), { code: 'TIMEOUT' }));
          }, timeoutMs);
        }),
      ]);
      return { name: 'database', status: 'ok' };
    } catch (error) {
      options.onFailure?.(errorCode(error));
      return { name: 'database', status: 'unavailable' };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Placeholder check when no database is configured (development only). */
export const databaseNotConfigured = (): Promise<HealthCheckResult> =>
  Promise.resolve({ name: 'database', status: 'degraded' });
