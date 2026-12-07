import path from 'node:path';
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
  /** Supabase project URL (IMP-06). Absent in development → API v1 stays fail-closed. */
  readonly supabaseUrl?: string;
  /** Supabase secret key, server only (invitations, deactivation, MFA reset). */
  readonly supabaseSecretKey?: string;
  /** Public web origin; invitation links land on `${webAppUrl}/invite`. */
  readonly webAppUrl: string;
  /** Base64 32-byte key for field encryption (bank accounts, IMP-08). Server only. */
  readonly dataEncryptionKey?: string;
  /** Private document storage folder (IMP-19); `.local/objects` by default in development. */
  readonly objectStoreDir?: string;
  /** Minutes between recurring-draft runs (IMP-31); 0 turns the timer off. Default 15. */
  readonly recurringRunMinutes: number;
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

function parseSupabaseUrl(raw: string | undefined, production: boolean): string | undefined {
  const value = raw?.trim().replace(/\/+$/, '') ?? '';
  if (value === '') {
    if (production) throw new ConfigError('SUPABASE_URL is required in production');
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('SUPABASE_URL must be an absolute URL');
  }
  if (
    url.protocol !== 'https:' &&
    !(url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  ) {
    throw new ConfigError('SUPABASE_URL must use https');
  }
  if (url.pathname !== '/' || url.hostname === 'supabase.com') {
    throw new ConfigError(
      'SUPABASE_URL must be the project API URL (https://<project-ref>.supabase.co), not a dashboard link',
    );
  }
  return url.origin;
}

function parseSecretKey(raw: string | undefined, production: boolean): string | undefined {
  const value = raw?.trim() ?? '';
  if (value === '') {
    if (production) throw new ConfigError('SUPABASE_SECRET_KEY is required in production');
    return undefined;
  }
  if (value.startsWith('sb_publishable_')) {
    throw new ConfigError('SUPABASE_SECRET_KEY must be a secret key, not the publishable key');
  }
  return value;
}

function parseDataKey(raw: string | undefined, production: boolean): string | undefined {
  const value = raw?.trim() ?? '';
  if (value === '') {
    if (production) throw new ConfigError('DATA_ENCRYPTION_KEY is required in production');
    return undefined;
  }
  if (Buffer.from(value, 'base64').length !== 32) {
    throw new ConfigError('DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  }
  return value;
}

function parseWebAppUrl(raw: string | undefined, production: boolean): string {
  const value = raw?.trim().replace(/\/+$/, '') ?? '';
  if (value === '') {
    if (production) throw new ConfigError('WEB_APP_URL is required in production');
    return 'http://127.0.0.1:5173';
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('WEB_APP_URL must be an absolute URL');
  }
  if (production && url.protocol !== 'https:')
    throw new ConfigError('WEB_APP_URL must use https in production');
  return url.origin;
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

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

function parseRunMinutes(raw: string | undefined): number {
  const v = raw?.trim();
  if (v === undefined || v === '') return 15;
  if (!/^\d{1,4}$/.test(v) || Number(v) > 1440)
    throw new ConfigError('RECURRING_RUN_MINUTES must be a whole number of minutes from 0 to 1440');
  return Number(v);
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
    recurringRunMinutes: parseRunMinutes(env.RECURRING_RUN_MINUTES),
    webAppUrl: parseWebAppUrl(env.WEB_APP_URL, production),
    ...optional('supabaseUrl', parseSupabaseUrl(env.SUPABASE_URL, production)),
    ...optional('supabaseSecretKey', parseSecretKey(env.SUPABASE_SECRET_KEY, production)),
    ...optional('dataEncryptionKey', parseDataKey(env.DATA_ENCRYPTION_KEY, production)),
    ...optional(
      'objectStoreDir',
      env.OBJECT_STORE_DIR?.trim() ||
        (production ? undefined : path.resolve(process.cwd(), '../../.local/objects')),
    ),
  };
}
