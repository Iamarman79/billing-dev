import {
  createDatabaseCheck,
  createEnvironmentCheck,
  createRuntimePool,
  databaseNotConfigured,
} from '@billing/database';
import { createLogger } from '@billing/shared';
import { createApp } from './app.js';
import { loadApiConfig } from './config.js';

const config = loadApiConfig();
const logger = createLogger({ service: 'api', level: config.logLevel });

const pool =
  config.databaseUrl === undefined
    ? undefined
    : createRuntimePool({
        url: config.databaseUrl,
        applicationName: 'billing-api',
        production: config.production,
        variableName: 'DATABASE_URL',
        onIdleError: (code) => {
          logger.warn('database idle client error', { code });
        },
      });
if (pool === undefined) {
  logger.warn(
    'DATABASE_URL not set; readiness reports the database as degraded (run `pnpm db:up`)',
  );
}

const app = createApp({
  version: config.version,
  logger,
  corsOrigins: config.corsOrigins,
  cursorSecret: config.cursorSecret,
  // No authenticator until IMP-06: every /api/v1 resource answers 401 (fail closed).
  readinessChecks:
    pool === undefined
      ? [databaseNotConfigured]
      : [
          createDatabaseCheck(pool, {
            onFailure: (code) => {
              logger.warn('database readiness check failed', { code });
            },
          }),
          // Environment separation (IMP-05): the database must be marked APP_ENV.
          createEnvironmentCheck(pool, config.appEnv, {
            onFailure: (code) => {
              logger.error('environment check failed', { code, appEnv: config.appEnv });
            },
          }),
        ],
});

const server = app.listen(config.port, config.host, () => {
  logger.info('api listening', {
    host: config.host,
    port: config.port,
    version: config.version,
    appEnv: config.appEnv,
    database: pool === undefined ? 'not configured' : 'configured',
  });
});

server.on('error', (err) => {
  logger.error('api failed to start', { errorName: err.name, message: err.message });
  process.exit(1);
});

const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('api shutting down', { signal });
  const timer = setTimeout(() => {
    logger.error('api shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();
  server.close((err) => {
    void (pool?.end() ?? Promise.resolve()).finally(() => {
      if (err) {
        logger.error('api shutdown error', { errorName: err.name });
        process.exit(1);
      }
      logger.info('api stopped');
      process.exit(0);
    });
  });
  server.closeIdleConnections();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
