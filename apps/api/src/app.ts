import { randomUUID } from 'node:crypto';
import {
  type HealthCheckResult,
  type Logger,
  buildHealthPayload,
  httpStatusForHealth,
} from '@billing/shared';
import { API_BASE_PATH, type ErrorEnvelopeDto, buildOpenApiDocument } from '@billing/validation';
import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
  type Response,
  Router,
} from 'express';
import { ApiError, malformed } from './http/api-error.js';
import {
  type Authenticator,
  type PrincipalLoader,
  type TokenVerifier,
  requireAuth,
} from './http/auth.js';
import { apiSecurityHeaders, corsAllowlist, requireJsonBody } from './http/middleware.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A readiness check (e.g. the IMP-02 database check). */
export type ReadinessCheck = () => Promise<HealthCheckResult>;

/** Context handed to API v1 route modules. */
export interface RouteContext {
  readonly logger: Logger;
  readonly cursorSecret: string;
}

export interface AppOptions {
  readonly version: string;
  readonly logger: Logger;
  readonly readinessChecks?: readonly ReadinessCheck[];
  /** Single-step authenticator (tests). Absent with no verifier → every route is 401. */
  readonly authenticator?: Authenticator;
  /** IMP-06: verifies Supabase access tokens. */
  readonly verifyToken?: TokenVerifier;
  /** IMP-06: loads the ACTIVE internal user for a verified identity. */
  readonly loadPrincipal?: PrincipalLoader;
  /** Roles that must use MFA (D03 #5). */
  readonly mfaRoles?: readonly string[];
  /** Exact browser origins allowed to call the API cross-origin (SR-X01). */
  readonly corsOrigins?: readonly string[];
  /** Secret for signing pagination cursors. */
  readonly cursorSecret?: string;
  /** Registers authenticated API v1 routes (business modules from IMP-06 onward). */
  readonly routes?: (router: Router, context: RouteContext) => void;
  /**
   * Registers the few unauthenticated v1 routes that carry their own proof, e.g. a
   * short-lived signed download link (IMP-19). Keep this list tiny and reviewed.
   */
  readonly publicRoutes?: (router: Router, context: RouteContext) => void;
  /** Maximum JSON body size. */
  readonly bodyLimit?: string;
}

export function requestIdOf(res: Response): string {
  return String(res.locals.requestId);
}

/**
 * Assigns a request ID per request (NFR-10). A client-supplied X-Request-Id is
 * echoed only if it is a well-formed UUID, preventing log/header injection.
 */
const requestId: RequestHandler = (req, res, next) => {
  const incoming = req.get('x-request-id');
  const id = incoming !== undefined && UUID_RE.test(incoming) ? incoming : randomUUID();
  res.locals.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
};

function envelope(error: ApiError, res: Response): ErrorEnvelopeDto {
  return {
    error: {
      code: error.code,
      message: error.message,
      fields: [...error.fields],
      ...(error.latestRevision === undefined ? {} : { latestRevision: error.latestRevision }),
    },
    requestId: requestIdOf(res),
  };
}

/** Maps body-parser failures to safe 400s (their own messages may echo input). */
function bodyParserError(err: unknown): ApiError | undefined {
  if (typeof err !== 'object' || err === null || !('type' in err)) return undefined;
  switch (err.type) {
    case 'entity.parse.failed':
      return malformed('Request body is not valid JSON');
    case 'entity.too.large':
      return malformed('Request body is too large');
    case 'encoding.unsupported':
    case 'charset.unsupported':
      return malformed('Request body encoding is not supported');
    default:
      return undefined;
  }
}

export function createApp(options: AppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  // Query strings parse to flat strings only (no nested objects/arrays from `a[b]=`).
  app.set('query parser', 'simple');
  app.use(requestId);

  app.use((req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      options.logger.info('request', {
        requestId: requestIdOf(res),
        method: req.method,
        // Path only: query strings may carry identifiers and are not logged.
        path: req.path,
        status: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - started) / 1_000_000n),
      });
    });
    next();
  });

  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  // Liveness: the process is up and serving HTTP. Never touches dependencies.
  app.get('/health/live', noStore, (_req, res) => {
    res.status(200).json(buildHealthPayload({ service: 'api', version: options.version }));
  });

  // Readiness: dependencies required to serve traffic are available.
  app.get('/health/ready', noStore, async (_req, res) => {
    const checks = await Promise.all(
      (options.readinessChecks ?? []).map(async (check, index) => {
        try {
          return await check();
        } catch {
          return { name: `check-${String(index)}`, status: 'unavailable' } as const;
        }
      }),
    );
    const payload = buildHealthPayload({ service: 'api', version: options.version, checks });
    res.status(httpStatusForHealth(payload.status)).json(payload);
  });

  // ---- API v1 (IMP-03) -------------------------------------------------------
  const v1 = Router();
  v1.use(apiSecurityHeaders);
  v1.use(corsAllowlist(options.corsOrigins ?? []));

  // Public: the contract itself (no secrets, no data).
  const openApi = buildOpenApiDocument({ version: options.version });
  v1.get('/openapi.json', (_req, res) => {
    res.status(200).json(openApi);
  });

  options.publicRoutes?.(v1, { logger: options.logger, cursorSecret: options.cursorSecret ?? '' });

  // Everything else is authenticated before routing, so unauthenticated callers cannot
  // learn which resources or routes exist (SRS §15 "consistent policy").
  v1.use(
    requireAuth({
      ...(options.authenticator === undefined ? {} : { authenticator: options.authenticator }),
      ...(options.verifyToken === undefined ? {} : { verifyToken: options.verifyToken }),
      ...(options.loadPrincipal === undefined ? {} : { loadPrincipal: options.loadPrincipal }),
      mfaRoles: options.mfaRoles ?? [],
      // Invitation acceptance runs before an internal user exists.
      allowUnprovisioned: (path) => path === '/invitations/accept',
      // Reachable before MFA so the client can discover that MFA is required.
      mfaExempt: (path) => path === '/me' || path === '/invitations/accept',
    }),
  );
  v1.use(requireJsonBody);
  v1.use(express.json({ limit: options.bodyLimit ?? '256kb', strict: true }));
  options.routes?.(v1, {
    logger: options.logger,
    cursorSecret: options.cursorSecret ?? '',
  });
  v1.use((_req, _res, next) => {
    next(new ApiError('NOT_FOUND'));
  });
  app.use(API_BASE_PATH, v1);

  app.use((_req, _res, next) => {
    next(new ApiError('NOT_FOUND'));
  });

  // Single place where errors become responses: catalog status + safe envelope only.
  const onError: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    const apiError =
      err instanceof ApiError ? err : (bodyParserError(err) ?? new ApiError('INTERNAL_ERROR'));
    if (apiError.status >= 500) {
      options.logger.error('request failed', {
        requestId: requestIdOf(res),
        code: apiError.code,
        errorName: err instanceof Error ? err.name : 'unknown',
      });
    }
    if (apiError.retryAfterSeconds !== undefined) {
      res.setHeader('Retry-After', String(apiError.retryAfterSeconds));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(apiError.status).json(envelope(apiError, res));
  };
  app.use(onError);

  return app;
}
