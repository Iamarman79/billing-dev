import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ERROR_CATALOG,
  ErrorEnvelope,
  ListQuery,
  RevisionAction,
  buildOpenApiDocument,
  currencyCode,
  decimalString,
  isoDate,
  money,
} from '../src/index.js';

describe('decimal strings (money is never a JSON number)', () => {
  const amount = decimalString({ scale: 2 });

  it.each(['0', '0.5', '10000.00', '99999999999999.99'])('accepts %s', (v) => {
    expect(amount.safeParse(v).success).toBe(true);
  });

  it.each([
    ['a number', 10000],
    ['exponent', '1e3'],
    ['leading plus', '+1'],
    ['leading zero', '01'],
    ['too many decimals', '1.005'],
    ['thousands separator', '1,000.00'],
    ['negative', '-1'],
    ['NaN', 'NaN'],
    ['empty', ''],
    ['too many integer digits', '123456789012345'],
  ])('rejects %s', (_label, v) => {
    expect(amount.safeParse(v).success).toBe(false);
  });

  it('supports negatives and positivity when asked', () => {
    expect(decimalString({ allowNegative: true }).safeParse('-1.5').success).toBe(true);
    expect(decimalString({ positive: true }).safeParse('0.000').success).toBe(false);
    expect(decimalString({ positive: true }).safeParse('0.001').success).toBe(true);
    expect(decimalString({ scale: 0 }).safeParse('100').success).toBe(true);
    expect(decimalString({ scale: 0 }).safeParse('100.0').success).toBe(false);
  });

  it('money is a strict {amount, currency} object', () => {
    expect(money.safeParse({ amount: '11800.00', currency: 'INR' }).success).toBe(true);
    expect(money.safeParse({ amount: 11800, currency: 'INR' }).success).toBe(false);
    expect(money.safeParse({ amount: '1', currency: 'inr' }).success).toBe(false);
    expect(money.safeParse({ amount: '1', currency: 'INR', extra: 1 }).success).toBe(false);
  });
});

describe('dates and codes', () => {
  it('accepts only real calendar dates', () => {
    expect(isoDate.safeParse('2026-12-02').success).toBe(true);
    expect(isoDate.safeParse('2026-02-30').success).toBe(false);
    expect(isoDate.safeParse('2026-12-02T00:00:00Z').success).toBe(false);
    expect(currencyCode.safeParse('JPY').success).toBe(true);
  });
});

describe('pagination', () => {
  it('defaults to 25 and caps at 100', () => {
    expect(ListQuery.parse({})).toEqual({ limit: 25 });
    expect(ListQuery.parse({ limit: '100', cursor: 'abc' })).toEqual({ limit: 100, cursor: 'abc' });
    for (const bad of ['0', '101', '-1', '1e2', '2.5', 'ten']) {
      expect(ListQuery.safeParse({ limit: bad }).success).toBe(false);
    }
    expect(ListQuery.safeParse({ sort: 'x' }).success).toBe(false);
  });

  it('revision actions need a positive integer', () => {
    expect(RevisionAction.safeParse({ expectedRevision: 4 }).success).toBe(true);
    expect(RevisionAction.safeParse({ expectedRevision: '4' }).success).toBe(false);
    expect(RevisionAction.safeParse({ expectedRevision: 0 }).success).toBe(false);
  });
});

describe('error envelope', () => {
  it('maps every code to the status required by SRS §15', () => {
    expect(
      Object.fromEntries(Object.entries(ERROR_CATALOG).map(([code, v]) => [code, v.status])),
    ).toEqual({
      MALFORMED_REQUEST: 400,
      AUTH_REQUIRED: 401,
      FORBIDDEN: 403,
      MFA_REQUIRED: 403,
      REAUTHENTICATION_REQUIRED: 403,
      NOT_FOUND: 404,
      REVISION_CONFLICT: 409,
      ALLOCATION_CONFLICT: 409,
      LAST_ADMIN_PROTECTED: 409,
      INVITATION_UNAVAILABLE: 409,
      IDEMPOTENCY_MISMATCH: 409,
      VALIDATION_FAILED: 422,
      RATE_LIMITED: 429,
      INTERNAL_ERROR: 500,
      UNAVAILABLE: 503,
    });
  });

  it('accepts the BSD-006 §24 example and rejects extra keys', () => {
    const example = {
      error: { code: 'REVISION_CONFLICT', message: 'Draft changed', fields: [], latestRevision: 5 },
      requestId: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e',
    };
    expect(ErrorEnvelope.safeParse(example).success).toBe(true);
    expect(
      ErrorEnvelope.safeParse({ ...example, error: { ...example.error, stack: 'at x' } }).success,
    ).toBe(false);
    expect(
      ErrorEnvelope.safeParse({ ...example, error: { ...example.error, code: 'WHATEVER' } })
        .success,
    ).toBe(false);
  });
});

describe('OpenAPI document', () => {
  const doc = buildOpenApiDocument();

  it('is OpenAPI 3.1 with bearer security by default', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.servers).toEqual([{ url: '/api/v1', description: 'Relative to the API origin' }]);
  });

  it('resolves every $ref', () => {
    const refs: string[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (typeof node === 'object' && node !== null) {
        for (const [k, v] of Object.entries(node)) {
          if (k === '$ref' && typeof v === 'string') refs.push(v);
          else walk(v);
        }
      }
    };
    walk(doc);
    expect(refs.length).toBeGreaterThan(10);
    for (const r of refs) {
      const target = r
        .replace(/^#\//, '')
        .split('/')
        .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], doc);
      expect(target, r).toBeDefined();
    }
  });

  it('documents every error response with the ErrorEnvelope schema', () => {
    const responses = (doc.components as { responses: Record<string, { content: unknown }> })
      .responses;
    expect(Object.keys(responses).sort()).toEqual(
      [
        'AuthRequired',
        'Conflict',
        'Forbidden',
        'InternalError',
        'MalformedRequest',
        'NotFound',
        'RateLimited',
        'Unavailable',
        'ValidationFailed',
      ].sort(),
    );
    for (const response of Object.values(responses)) {
      expect(response.content).toEqual({
        'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } },
      });
    }
  });

  it('exports component schemas generated from the Zod contracts', () => {
    const schemas = (doc.components as { schemas: Record<string, Record<string, unknown>> })
      .schemas;
    expect(Object.keys(schemas)).toEqual(
      expect.arrayContaining([
        'ErrorEnvelope',
        'ErrorBody',
        'FieldError',
        'ListQuery',
        'RevisionAction',
        'HealthPayload',
      ]),
    );
    expect(schemas.ErrorEnvelope?.additionalProperties).toBe(false);
  });
});

describe('committed contract', () => {
  it('docs/contracts/openapi.v1.json is up to date (run `pnpm contracts:generate`)', () => {
    const committed = readFileSync(
      new URL('../../../docs/contracts/openapi.v1.json', import.meta.url),
      'utf8',
    );
    expect(committed).toBe(`${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`);
  });
});
