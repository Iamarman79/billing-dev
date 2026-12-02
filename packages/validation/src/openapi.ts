import { z } from 'zod';
import { ERROR_CATALOG, type ErrorCode } from './errors.js';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './envelopes.js';
import { contracts } from './registry.js';
// Side-effect import: registers HealthPayload so every entry point documents it.
import './health.js';

export const API_VERSION = 'v1';
export const API_BASE_PATH = '/api/v1';

type JsonObject = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const responseRef = (name: string) => ({ $ref: `#/components/responses/${name}` });

/** Error responses shared by every operation, keyed by HTTP status. */
const ERROR_RESPONSES: Record<string, { name: string; codes: ErrorCode[] }> = {
  '400': { name: 'MalformedRequest', codes: ['MALFORMED_REQUEST'] },
  '401': { name: 'AuthRequired', codes: ['AUTH_REQUIRED'] },
  '403': { name: 'Forbidden', codes: ['FORBIDDEN'] },
  '404': { name: 'NotFound', codes: ['NOT_FOUND'] },
  '409': {
    name: 'Conflict',
    codes: ['REVISION_CONFLICT', 'ALLOCATION_CONFLICT', 'IDEMPOTENCY_MISMATCH'],
  },
  '422': { name: 'ValidationFailed', codes: ['VALIDATION_FAILED'] },
  '429': { name: 'RateLimited', codes: ['RATE_LIMITED'] },
  '500': { name: 'InternalError', codes: ['INTERNAL_ERROR'] },
  '503': { name: 'Unavailable', codes: ['UNAVAILABLE'] },
};

function errorResponse(codes: ErrorCode[], retryAfter: boolean): JsonObject {
  return {
    description: codes.map((c) => `${c}: ${ERROR_CATALOG[c].message}`).join(' '),
    headers: {
      'X-Request-Id': { $ref: '#/components/headers/RequestId' },
      ...(retryAfter ? { 'Retry-After': { $ref: '#/components/headers/RetryAfter' } } : {}),
    },
    content: { 'application/json': { schema: ref('ErrorEnvelope') } },
  };
}

/** The standard error responses for an operation: `{ "400": {$ref}, … }`. */
export function standardErrors(...statuses: string[]): JsonObject {
  return Object.fromEntries(
    statuses.map((s) => {
      const entry = ERROR_RESPONSES[s];
      if (entry === undefined) throw new Error(`no standard error response for ${s}`);
      return [s, responseRef(entry.name)];
    }),
  );
}

/**
 * OpenAPI 3.1 document for API v1 (IMP-03 skeleton). Business paths are added by the
 * tasks that implement them; component schemas come from the Zod registry, so the
 * contract and the runtime validation can never drift apart.
 */
export function buildOpenApiDocument(options: { version?: string } = {}): JsonObject {
  const { schemas } = z.toJSONSchema(contracts, {
    uri: (id) => `#/components/schemas/${id}`,
    // Input side: what clients send (ListQuery transforms strings to numbers internally).
    io: 'input',
  });
  const components: JsonObject = {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Supabase access token, verified server-side (TR-12; IMP-06).',
      },
    },
    // Sorted by name so the document is byte-identical regardless of module load order.
    schemas: Object.fromEntries(
      Object.entries(schemas)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, schema]) => {
          const copy: JsonObject = { ...(schema as JsonObject) };
          delete copy.$schema;
          delete copy.$id;
          delete copy.id;
          return [id, copy];
        }),
    ),
    headers: {
      RequestId: {
        description: 'Request ID (UUID) for support and log correlation.',
        schema: { type: 'string', format: 'uuid' },
      },
      RetryAfter: {
        description: 'Seconds to wait before retrying.',
        schema: { type: 'integer', minimum: 0 },
      },
    },
    parameters: {
      Limit: {
        name: 'limit',
        in: 'query',
        required: false,
        description: `Page size (default ${String(PAGE_LIMIT_DEFAULT)}, maximum ${String(PAGE_LIMIT_MAX)}).`,
        schema: {
          type: 'integer',
          minimum: 1,
          maximum: PAGE_LIMIT_MAX,
          default: PAGE_LIMIT_DEFAULT,
        },
      },
      Cursor: {
        name: 'cursor',
        in: 'query',
        required: false,
        description:
          'Opaque cursor from a previous page’s `nextCursor`, bound to the same filters.',
        schema: { type: 'string', maxLength: 512 },
      },
      IdempotencyKey: {
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description:
          'Opaque UUID; required for financial mutations. Same key + different payload → 409.',
        schema: { type: 'string', format: 'uuid' },
      },
      RequestIdHeader: {
        name: 'X-Request-Id',
        in: 'header',
        required: false,
        description: 'Optional client UUID; echoed when valid, otherwise replaced.',
        schema: { type: 'string', format: 'uuid' },
      },
    },
    responses: Object.fromEntries(
      Object.entries(ERROR_RESPONSES).map(([status, entry]) => [
        entry.name,
        errorResponse(entry.codes, status === '429' || status === '503'),
      ]),
    ),
  };

  const healthOperation = (summary: string, ready: boolean): JsonObject => ({
    tags: ['Operations'],
    summary,
    security: [],
    responses: {
      '200': {
        description: ready ? 'Ready (or degraded).' : 'Process is alive.',
        content: { 'application/json': { schema: ref('HealthPayload') } },
      },
      ...(ready
        ? {
            '503': {
              description: 'Not ready; a dependency is unavailable.',
              content: { 'application/json': { schema: ref('HealthPayload') } },
            },
          }
        : {}),
    },
  });

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'Invoice & Billing Management System API',
      version: options.version ?? '1.0.0-skeleton',
      description:
        'API v1 contract skeleton (IMP-03). Conventions: JSON UTF-8; bearer auth; UUID ids; ' +
        'YYYY-MM-DD dates; UTC ISO-8601 timestamps; money and quantities as decimal strings ' +
        '(never numbers); unknown fields rejected; cursor pagination (default 25, max 100); ' +
        'Idempotency-Key on financial mutations; errors use the ErrorEnvelope.',
    },
    servers: [{ url: API_BASE_PATH, description: 'Relative to the API origin' }],
    security: [{ bearerAuth: [] }],
    tags: [{ name: 'Operations', description: 'Health and contract discovery.' }],
    paths: {
      // Probes live outside /api/v1 (infrastructure, not API resources): per-path server.
      '/health/live': {
        servers: [{ url: '/' }],
        get: healthOperation('Liveness probe', false),
      },
      '/health/ready': {
        servers: [{ url: '/' }],
        get: healthOperation('Readiness probe (includes database)', true),
      },
      '/openapi.json': {
        get: {
          tags: ['Operations'],
          summary: 'This OpenAPI document',
          security: [],
          responses: {
            '200': { description: 'OpenAPI 3.1 document.', content: { 'application/json': {} } },
          },
        },
      },
    },
    components,
  };
}
