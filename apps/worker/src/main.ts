import {
  createDatabaseCheck,
  createSchemaCheck,
  missingRelations,
  createEnvironmentCheck,
  createRuntimePool,
  databaseNotConfigured,
} from '@billing/database';
import { hostname } from 'node:os';
import { createLogger } from '@billing/shared';
import { createFieldCipher, createLocalObjectStore } from '@billing/shared/server';
import { loadWorkerConfig } from './config.js';
import { createHealthServer } from './health.js';
import { MockIrpAdapter } from './irp/adapter.js';
import { irpRegisterHandler } from './irp/register-handler.js';
import { unknownOutcome } from './jobs/errors.js';
import { type JobHandler, createJobProcessor } from './jobs/processor.js';
import { pdfHandler } from './pdf/pdf-handler.js';
import { createPdfRenderer } from './pdf/renderer.js';
import { createRunner } from './runner.js';

const config = loadWorkerConfig();
const logger = createLogger({ service: 'worker', level: config.logLevel });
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
} else {
  // Catch a database that is behind the code before anyone hits a confusing 500.
  void missingRelations(pool).then(
    (missing) => {
      if (missing.length > 0)
        logger.error('database schema is behind the code: stop the app and run `pnpm db:up`', {
          missing: missing.join(','),
        });
    },
    () => undefined,
  );
}

// Durable jobs (IMP-18). The real IRP integration is not configured yet: outside
// production a mock IRP is used; in production e-invoice jobs go to review.
const irp = config.production ? null : new MockIrpAdapter();
const renderer = createPdfRenderer(
  config.pdfBrowserPath === undefined ? {} : { executablePath: config.pdfBrowserPath },
);
const handlers: Record<string, JobHandler> = {
  'invoice.pdf': pdfHandler({
    store:
      config.objectStoreDir === undefined ? null : createLocalObjectStore(config.objectStoreDir),
    renderer,
    cipher:
      config.dataEncryptionKey === undefined ? null : createFieldCipher(config.dataEncryptionKey),
  }),
  'irp.register':
    irp === null
      ? () => Promise.reject(unknownOutcome('IRP_NOT_CONFIGURED', 'No IRP provider is configured'))
      : irpRegisterHandler(irp),
};
const processor =
  pool === undefined
    ? undefined
    : createJobProcessor({
        pool,
        logger,
        workerId: `${hostname()}:${String(process.pid)}`,
        handlers,
        reviewTypes: ['irp.register'],
      });
const runner = createRunner({
  tickMs: config.tickMs,
  logger,
  ...(processor === undefined
    ? {}
    : {
        onTick: async () => {
          await processor.tick();
        },
      }),
});
const health = createHealthServer({
  version: config.version,
  readinessChecks: [
    () => runner.check(),
    ...(pool === undefined
      ? [databaseNotConfigured]
      : [
          // Database behind the code (migrations not applied) → not ready, with a hint.
          createSchemaCheck(pool, (missing) => {
            logger.error('database schema is behind the code: run `pnpm db:up`', {
              missing: missing.join(','),
            });
          }),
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
    .then(() => renderer.close())
    .then(() => pool?.end())
    .then(() => {
      logger.info('worker stopped');
      process.exit(0);
    });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
