import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from './api-error.js';

/**
 * Opaque, signed pagination cursors (BSD-006 §22: "opaque signed cursor bound to
 * filters … stable tuple sort (date,id)"). Payload is base64url JSON; the signature is
 * HMAC-SHA256 over payload + a hash of the active filters, so a cursor cannot be forged,
 * edited, or replayed against a different filter set.
 */
export interface CursorPosition {
  /** Values of the sort tuple of the last row returned, e.g. ["2026-12-02", "<uuid>"]. */
  readonly after: readonly (string | number)[];
}

const VERSION = 1;

function filterKey(filters: Readonly<Record<string, unknown>>): string {
  const sorted = Object.keys(filters)
    .sort()
    .map((k) => [k, filters[k] ?? null]);
  return JSON.stringify(sorted);
}

function sign(secret: string, payload: string, filters: Readonly<Record<string, unknown>>): Buffer {
  return createHmac('sha256', secret)
    .update(payload)
    .update('\n')
    .update(filterKey(filters))
    .digest();
}

export function encodeCursor(
  position: CursorPosition,
  filters: Readonly<Record<string, unknown>>,
  secret: string,
): string {
  const payload = Buffer.from(JSON.stringify({ v: VERSION, a: position.after })).toString(
    'base64url',
  );
  return `${payload}.${sign(secret, payload, filters).toString('base64url')}`;
}

const invalid = () =>
  new ApiError('VALIDATION_FAILED', {
    fields: [
      {
        path: 'query.cursor',
        code: 'invalid_cursor',
        message: 'Cursor is invalid or does not match the filters',
      },
    ],
  });

export function decodeCursor(
  cursor: string,
  filters: Readonly<Record<string, unknown>>,
  secret: string,
): CursorPosition {
  const [payload, signature, extra] = cursor.split('.');
  if (payload === undefined || signature === undefined || extra !== undefined) throw invalid();
  const expected = sign(secret, payload, filters);
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid();
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      v?: unknown;
      a?: unknown;
    };
    if (parsed.v !== VERSION || !Array.isArray(parsed.a)) throw invalid();
    const after = parsed.a.filter(
      (x): x is string | number => typeof x === 'string' || typeof x === 'number',
    );
    if (after.length !== parsed.a.length) throw invalid();
    return { after };
  } catch {
    throw invalid();
  }
}
