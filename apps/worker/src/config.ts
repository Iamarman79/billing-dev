import {
  type AppEnvironment,
  DatabaseConfigError,
  parseAppEnvironment,
  parseRuntimeDatabaseUrl,
} from '@billing/database';
import path from 'node:path';
import { type LogLevel, parseLogLevel } from '@billing/shared';

export interface WorkerConfig {
  readonly healthHost: string;
  readonly healthPort: number;
  readonly tickMs: number;
  readonly version: string;
  readonly logLevel: LogLevel;
  readonly production: boolean;
  /** Deployment environment; must match the database marker (IMP-05). */
  readonly appEnv: AppEnvironment;
  /** Runtime connection as billing_worker (IMP-02). Optional in development only. */
  readonly databaseUrl?: string;
  /** Private document storage folder (IMP-19). Defaults to `.local/objects` outside production. */
  readonly objectStoreDir?: string;
  /** Field-encryption key, to print full bank account numbers on PDFs (IMP-08/19). */
  readonly dataEncryptionKey?: string;
  /** Chromium executable for PDF rendering; defaults to Playwright's installed Chromium. */
  readonly pdfBrowserPath?: string;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

function parseInteger(
  raw: string | undefined,
  fallback: number,
  name: string,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new ConfigError(`${name} must be an integer`);
  const value = Number(raw);
  if (value < min || value > max)
    throw new ConfigError(`${name} must be between ${min} and ${max}`);
  return value;
}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof DatabaseConfigError) throw new ConfigError(error.message);
    throw error;
  }
}

function optionalPath<K extends string>(
  key: K,
  raw: string | undefined,
  fallback: string | undefined,
): Partial<Record<K, string>> {
  const value = raw?.trim() || fallback;
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const isProduction = env.NODE_ENV === 'production';
  const databaseUrl = wrap(() =>
    parseRuntimeDatabaseUrl(env.WORKER_DATABASE_URL, {
      production: isProduction,
      name: 'WORKER_DATABASE_URL',
    }),
  );
  const appEnv = wrap(() => parseAppEnvironment(env));
  return {
    healthHost: env.WORKER_HEALTH_HOST?.trim() || (isProduction ? '0.0.0.0' : '127.0.0.1'),
    // A platform-injected PORT (e.g. when deployed as a web service) takes precedence.
    healthPort: parseInteger(
      env.PORT ?? env.WORKER_HEALTH_PORT,
      3100,
      'WORKER_HEALTH_PORT',
      0,
      65535,
    ),
    tickMs: parseInteger(env.WORKER_TICK_MS, 5000, 'WORKER_TICK_MS', 100, 600_000),
    version: env.APP_VERSION?.trim() || '0.0.0-dev',
    logLevel: parseLogLevel(env.LOG_LEVEL),
    production: isProduction,
    appEnv,
    ...(databaseUrl === undefined ? {} : { databaseUrl }),
    ...optionalPath(
      'objectStoreDir',
      env.OBJECT_STORE_DIR,
      isProduction ? undefined : path.resolve(process.cwd(), '../../.local/objects'),
    ),
    ...optionalPath('dataEncryptionKey', env.DATA_ENCRYPTION_KEY, undefined),
    ...optionalPath('pdfBrowserPath', env.PDF_BROWSER_PATH, undefined),
  };
}
