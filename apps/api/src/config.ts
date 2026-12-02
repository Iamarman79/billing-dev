import { randomBytes } from 'node:crypto';
import {
  type AppEnvironment,
  DatabaseConfigError,
  parseAppEnvironment,
  parseRuntimeDatabaseUrl,
} from '@billing/database';
import { type LogLevel, parseLogLevel } from '@billing/shared';

export interface ApiConfig {
  readonly host: string;
  readonly port: number;
  readonly version: string;
  readonly logLevel: LogLevel;
  readonly production: boolean;
  /** Deployment environment; must match the database marker (IMP-05). */
  readonly appEnv: AppEnvironment;
  /** Runtime connection as billing_api (IMP-02). Optional in development only. */
  readonly databaseUrl?: string;
  /** Exact browser origins allowed cross-origin (IMP-03; SR-X01). */
  readonly corsOrigins: readonly string[];
  /** HMAC secret for pagination cursors (IMP-03). Random per process in development. */
  readonly cursorSecret: string;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** Parses a TCP port; rejects anything that is not an integer in 0–65535. */
export function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new ConfigError(`${name} must be an integer port`);
  const port = Number(raw);
  if (port > 65535) throw new ConfigError(`${name} must be between 0 and 65535`);
  return port;
}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof DatabaseConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

function runtimeUrl(raw: string | undefined, production: boolean, name: string) {
  return wrap(() => parseRuntimeDatabaseUrl(raw, { production, name }));
}

/** Parses API_CORS_ORIGINS: comma-separated exact origins; HTTPS only in production. */
export function parseCorsOrigins(raw: string | undefined, production: boolean): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  return raw.split(',').map((entry) => {
    const value = entry.trim();
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ConfigError('API_CORS_ORIGINS must contain absolute origins');
    }
    if (url.origin !== value || value === '*') {
      throw new ConfigError(
        'API_CORS_ORIGINS entries must be exact origins (scheme://host[:port])',
      );
    }
    if (production && url.protocol !== 'https:') {
      throw new ConfigError('API_CORS_ORIGINS must use https in production');
    }
    return value;
  });
}

function cursorSecret(raw: string | undefined, production: boolean): string {
  const value = raw?.trim() ?? '';
  if (value === '') {
    if (production) throw new ConfigError('API_CURSOR_SECRET is required in production');
    return randomBytes(32).toString('base64url');
  }
  if (value.length < 32) throw new ConfigError('API_CURSOR_SECRET must be at least 32 characters');
  return value;
}

/**
 * Reads API configuration from the environment. Render injects PORT, which
 * takes precedence over the local-development API_PORT.
 */
export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const production = env.NODE_ENV === 'production';
  const databaseUrl = runtimeUrl(env.DATABASE_URL, production, 'DATABASE_URL');
  const appEnv = wrap(() => parseAppEnvironment(env));
  return {
    host: env.API_HOST?.trim() || (production ? '0.0.0.0' : '127.0.0.1'),
    port: parsePort(env.PORT ?? env.API_PORT, 3000, env.PORT === undefined ? 'API_PORT' : 'PORT'),
    version: env.APP_VERSION?.trim() || '0.0.0-dev',
    logLevel: parseLogLevel(env.LOG_LEVEL),
    production,
    appEnv,
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    corsOrigins: parseCorsOrigins(env.API_CORS_ORIGINS, production),
    cursorSecret: cursorSecret(env.API_CURSOR_SECRET, production),
  };
}
