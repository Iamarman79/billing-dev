import {
  createDatabaseCheck,
  createEnvironmentCheck,
  createRuntimePool,
  databaseNotConfigured,
} from '@billing/database';
import { createLogger } from '@billing/shared';
import { loadWorkerConfig } from './config.js';
import { createHealthServer } from './health.js';
import { createRunner } from './runner.js';

const config = loadWorkerConfig();
const logger = createLogger({ service: 'worker', level: config.logLevel });
const runner = createRunner({ tickMs: config.tickMs, logger });
const pool =
  config.databaseUrl === undefined
    ? undefined
    : createRuntimePool({
        url: config.databaseUrl,
        applicationName: 'billing-worker',
        production: config.production,
        variableName: 'WORKER_DATABASE_URL',
        max: 3,
        onIdleError: (code) => {
          logger.warn('database idle client error', { code });
        },
      });
if (pool === undefined) {
  logger.warn('WORKER_DATABASE_URL not set; readiness reports the database as degraded');
}
const health = createHealthServer({
  version: config.version,
  readinessChecks: [
    () => runner.check(),
    ...(pool === undefined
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
        ]),
  ],
});

health.on('error', (err) => {
  logger.error('worker health server failed', { errorName: err.name, message: err.message });
  process.exit(1);
});

health.listen(config.healthPort, config.healthHost, () => {
  logger.info('worker health listening', {
    host: config.healthHost,
    port: config.healthPort,
    version: config.version,
  });
  runner.start();
});

const SHUTDOWN_TIMEOUT_MS = 30_000;
let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('worker shutting down', { signal });
  const timer = setTimeout(() => {
    logger.error('worker shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref();
  void runner
    .stop()
    .then(
      () =>
        new Promise<void>((resolve) => {
          health.close(() => {
            resolve();
          });
        }),
    )
    .then(() => pool?.end())
    .then(() => {
      logger.info('worker stopped');
      process.exit(0);
    });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
