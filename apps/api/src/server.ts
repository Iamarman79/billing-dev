import {
  createDatabaseCheck,
  createSchemaCheck,
  missingRelations,
  createEnvironmentCheck,
  createRuntimePool,
  databaseNotConfigured,
} from '@billing/database';
import { createLogger } from '@billing/shared';
import { MFA_REQUIRED_ROLES } from '@billing/validation';
import { createApp } from './app.js';
import { registerFileRoute } from './invoices/documents.js';
import { createInvoiceRepository } from './invoices/repository.js';
import { createRecurringService, startRecurringScheduler } from './recurring/recurring.js';
import { registerApiRoutes } from './routes.js';
import { loadApiConfig } from './config.js';
import { createSupabaseIdentityProvider } from './identity/identity-provider.js';
import { createLocalObjectStore } from '@billing/shared/server';
import type { Router } from 'express';
import { createIdentityRepository } from './identity/repository.js';
import { createFieldCipher } from './lib/field-cipher.js';
import { createSupabaseTokenVerifier } from './identity/token-verifier.js';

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

// IMP-06: authentication needs both the database and Supabase; otherwise every /api/v1
// resource stays 401 (fail closed).
const repo = pool === undefined ? undefined : createIdentityRepository(pool);
const authEnabled = repo !== undefined && config.supabaseUrl !== undefined;
if (!authEnabled) {
  logger.warn(
    'authentication not configured (needs DATABASE_URL and SUPABASE_URL); API v1 denies all requests',
  );
}
const idp =
  config.supabaseUrl !== undefined && config.supabaseSecretKey !== undefined
    ? createSupabaseIdentityProvider({
        supabaseUrl: config.supabaseUrl,
        secretKey: config.supabaseSecretKey,
      })
    : undefined;

const cipher =
  config.dataEncryptionKey === undefined ? undefined : createFieldCipher(config.dataEncryptionKey);
if (cipher === undefined)
  logger.warn('DATA_ENCRYPTION_KEY not set; adding bank accounts is disabled (run `pnpm db:up`)');

const app = createApp({
  version: config.version,
  logger,
  corsOrigins: config.corsOrigins,
  cursorSecret: config.cursorSecret,
  ...(authEnabled
    ? {
        verifyToken: createSupabaseTokenVerifier({ supabaseUrl: config.supabaseUrl }),
        loadPrincipal: (identity) => repo.loadPrincipal(identity),
        mfaRoles: MFA_REQUIRED_ROLES,
        ...(pool === undefined
          ? {}
          : {
              publicRoutes: (router: Router) => {
                registerFileRoute(router, {
                  pool,
                  store:
                    config.objectStoreDir === undefined
                      ? null
                      : createLocalObjectStore(config.objectStoreDir),
                  secret: config.cursorSecret,
                });
              },
            }),
        routes: (router, ctx) => {
          if (pool === undefined) return; // unreachable: authentication requires the database
          registerApiRoutes(router, ctx, {
            pool,
            identity: repo,
            idp,
            cipher,
            webAppUrl: config.webAppUrl,
          });
        },
      }
    : {}),
  readinessChecks:
    pool === undefined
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
        ],
});

const server = app.listen(config.port, config.host, () => {
  logger.info('api listening', {
    host: config.host,
    port: config.port,
    version: config.version,
    appEnv: config.appEnv,
    database: pool === undefined ? 'not configured' : 'configured',
    authentication: authEnabled ? 'supabase' : 'disabled (fail closed)',
    teamManagement: idp === undefined ? 'disabled' : 'enabled',
  });
});

// Recurring drafts (IMP-31): generate due drafts on a timer. Safe with several instances.
const stopRecurring =
  pool === undefined || config.recurringRunMinutes === 0
    ? () => undefined
    : startRecurringScheduler(
        createRecurringService(pool, createInvoiceRepository(pool)),
        logger,
        config.recurringRunMinutes * 60_000,
      );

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
  stopRecurring();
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
