import { createHash } from 'node:crypto';
import { IDEMPOTENCY_HEADER, IdempotencyKey } from '@billing/validation';
import type { Request } from 'express';
import type pg from 'pg';
import { ApiError } from '../http/api-error.js';

/**
 * Idempotent financial commands (IMP-11 early M04a; BSD-006 §16, §18 TX-01). Used by the
 * draft, issue and payment endpoints (IMP-14/17/21):
 *
 *   const key = idempotencyKeyOf(req);
 *   await withTransaction(pool, (c) => runIdempotent(c, { actorId, operation: 'invoice.issue',
 *     key, hash: requestHash({ route, resourceId, revision, body }) }, () => issue(c, ...)));
 *
 * The record is written in the same transaction as the command, so a rolled-back command
 * leaves no record and can be retried. An exact replay returns the stored result; the
 * same key with a different request is 409 IDEMPOTENCY_MISMATCH. The caller still checks
 * the actor's current permissions before calling (authorization is re-checked on replay).
 */

/** JSON with object keys sorted at every level; `undefined` members dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** SHA-256 of the canonical request: route, resource, relevant revision and body. */
export function requestHash(parts: {
  route: string;
  resourceId?: string | null;
  revision?: number | null;
  body: unknown;
}): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        route: parts.route,
        resourceId: parts.resourceId ?? null,
        revision: parts.revision ?? null,
        body: parts.body ?? null,
      }),
    )
    .digest('hex');
}

/** Reads and validates the Idempotency-Key header (a UUID), required for the command. */
export function idempotencyKeyOf(req: Request): string {
  const parsed = IdempotencyKey.safeParse(req.get(IDEMPOTENCY_HEADER));
  if (!parsed.success) {
    throw new ApiError('VALIDATION_FAILED', {
      fields: [
        {
          path: `header.${IDEMPOTENCY_HEADER}`,
          code: 'invalid_idempotency_key',
          message: 'Send a new UUID as the Idempotency-Key for each distinct action.',
        },
      ],
    });
  }
  return parsed.data;
}

export interface CommandResult {
  readonly status: number;
  /** Stored for replay: resource IDs and status only, never tokens, URLs or secrets. */
  readonly body: unknown;
  readonly resourceId?: string;
}

/** Must be called inside the command's transaction (`c` is in BEGIN). */
export async function runIdempotent(
  c: pg.PoolClient,
  request: { actorId: string; operation: string; key: string; hash: string },
  command: () => Promise<CommandResult>,
): Promise<CommandResult & { replayed: boolean }> {
  const inserted = await c.query<{ id: string }>(
    `INSERT INTO billing.idempotency_records (actor_id, operation, key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (actor_id, operation, key) DO NOTHING RETURNING id`,
    [request.actorId, request.operation, request.key, request.hash],
  );
  const id = inserted.rows[0]?.id;
  if (id !== undefined) {
    const result = await command();
    await c.query(
      `UPDATE billing.idempotency_records
          SET result_status = $2, result = $3, resource_id = $4, completed_at = now()
        WHERE id = $1`,
      [id, result.status, JSON.stringify(result.body ?? null), result.resourceId ?? null],
    );
    return { ...result, replayed: false };
  }

  // The key exists (a concurrent duplicate waited for the first to commit).
  const existing = await c.query<{
    request_hash: string;
    result_status: number | null;
    result: unknown;
    resource_id: string | null;
  }>(
    `SELECT request_hash, result_status, result, resource_id FROM billing.idempotency_records
      WHERE actor_id = $1 AND operation = $2 AND key = $3 FOR UPDATE`,
    [request.actorId, request.operation, request.key],
  );
  const row = existing.rows[0];
  if (row === undefined) throw new ApiError('UNAVAILABLE', { retryAfterSeconds: 1 });
  if (row.request_hash !== request.hash) throw new ApiError('IDEMPOTENCY_MISMATCH');
  if (row.result_status === null) throw new ApiError('UNAVAILABLE', { retryAfterSeconds: 1 });
  return {
    status: row.result_status,
    body: row.result,
    ...(row.resource_id === null ? {} : { resourceId: row.resource_id }),
    replayed: true,
  };
}
