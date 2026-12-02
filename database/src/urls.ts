import { DB_ROLES } from './roles.js';

/** Connection-string helpers. Never log a raw URL: use `redactDatabaseUrl`. */

export class DatabaseConfigError extends Error {
  override readonly name = 'DatabaseConfigError';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const TLS_MODES = new Set(['require', 'verify-ca', 'verify-full']);

export function parseDatabaseUrl(raw: string, name = 'database URL'): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DatabaseConfigError(`${name} is not a valid URL`);
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new DatabaseConfigError(`${name} must use the postgresql:// scheme`);
  }
  if (url.hostname === '' || url.pathname.length <= 1) {
    throw new DatabaseConfigError(`${name} must include a host and database name`);
  }
  return url;
}

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** `postgresql://user:***@host:port/db`: safe for logs and console output. */
export function redactDatabaseUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.password !== '') url.password = '***';
    url.search = '';
    return url.toString();
  } catch {
    return '<invalid database URL>';
  }
}

/**
 * Production connections to a non-local host must use TLS (BSD-006 §02 "Use TLS").
 * Throws a configuration error instead of silently connecting in clear text.
 */
export function assertTlsForRemote(
  raw: string,
  options: { production: boolean; name: string },
): void {
  const url = parseDatabaseUrl(raw, options.name);
  if (!options.production || isLoopbackHost(url.hostname)) return;
  const mode = url.searchParams.get('sslmode');
  if (mode === null || !TLS_MODES.has(mode)) {
    throw new DatabaseConfigError(
      `${options.name} must set sslmode=require (or verify-ca/verify-full) in production`,
    );
  }
}

/** Returns a copy of `base` with different credentials and, optionally, database. */
export function withCredentials(
  base: string,
  user: string,
  password: string,
  database?: string,
): string {
  const url = parseDatabaseUrl(base);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  if (database !== undefined) url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
}

/**
 * Validates a **runtime** connection string (API / worker): well-formed, TLS for remote
 * hosts in production, required in production, and never the migration identity,
 * because runtime services must not be able to run DDL (SRS §15; IMP-02).
 */
export function parseRuntimeDatabaseUrl(
  raw: string | undefined,
  options: { production: boolean; name: string },
): string | undefined {
  const value = raw?.trim();
  if (value === undefined || value === '') {
    if (options.production)
      throw new DatabaseConfigError(`${options.name} is required in production`);
    return undefined;
  }
  const url = parseDatabaseUrl(value, options.name);
  if (decodeURIComponent(url.username) === DB_ROLES.migrator) {
    throw new DatabaseConfigError(
      `${options.name} must use a runtime identity, not ${DB_ROLES.migrator}`,
    );
  }
  assertTlsForRemote(value, options);
  return value;
}
