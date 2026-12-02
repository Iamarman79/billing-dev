import type pg from 'pg';
import { ApiError } from '../http/api-error.js';

/** Either the pool or a client inside a transaction. */
export type Db = pg.Pool | pg.PoolClient;

export function pgCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

/** Runs `fn` in a transaction; rolls back on any error. */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export interface AuditEntry {
  readonly actorId: string;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly requestId: string;
  readonly summary?: Record<string, unknown>;
}

/** Appends a SUCCESS audit event in the caller's transaction (BSD-006 §15). */
export async function audit(c: Db, e: AuditEntry): Promise<void> {
  await c.query(
    `INSERT INTO billing.audit_logs (actor_id, actor_kind, action, entity_type, entity_id, request_id, outcome, summary)
     VALUES ($1, 'USER', $2, $3, $4, $5, 'SUCCESS', $6)`,
    [e.actorId, e.action, e.entityType, e.entityId, e.requestId, JSON.stringify(e.summary ?? {})],
  );
}

/** Optimistic concurrency: 409 REVISION_CONFLICT with the latest revision. */
export function assertRevision(actual: number, expected: number): void {
  if (actual !== expected) throw new ApiError('REVISION_CONFLICT', { latestRevision: actual });
}

export const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

/** A DATE column as YYYY-MM-DD (pg returns Date objects at local midnight; avoid TZ drift). */
export function dateOnly(d: Date | string | null): string | null {
  if (d === null) return null;
  if (typeof d === 'string') return d.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${String(y)}-${m}-${day}`;
}
