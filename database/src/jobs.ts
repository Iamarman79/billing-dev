import type pg from 'pg';

/**
 * Durable job primitives (IMP-11 early M04a; BSD-006 §16). The worker loop, handlers
 * and job review screens arrive with IMP-18.
 *
 * - Enqueue inside the same transaction as the business change (outbox). A job key
 *   makes enqueueing idempotent.
 * - Claim with `FOR UPDATE SKIP LOCKED` in a short statement; a random lease token is
 *   issued per claim. Do the external work outside any database transaction.
 * - Complete or fail only with the current lease token (fencing): a worker whose lease
 *   expired and was reclaimed can no longer change the job.
 * - Retries back off with jitter. A job whose outcome is unknown goes to REVIEW, never
 *   blindly retried.
 */

/** A pg Pool or client (inside a transaction when enqueueing as an outbox). */
export type Queryable = Pick<pg.ClientBase, 'query'>;

export type JobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'REVIEW';

export interface ClaimedJob {
  readonly id: string;
  readonly jobKey: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly payloadVersion: number;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly leaseToken: string;
  readonly leaseUntil: Date;
  readonly requestId: string | null;
}

export interface JobLease {
  readonly id: string;
  readonly leaseToken: string;
}

interface JobRow {
  id: string;
  job_key: string;
  type: string;
  payload: Record<string, unknown>;
  payload_version: number;
  attempt: number;
  max_attempts: number;
  lease_token: string;
  lease_until: Date;
  request_id: string | null;
}

export async function enqueueJob(
  db: Queryable,
  job: {
    key: string;
    type: string;
    payload: Record<string, unknown>;
    payloadVersion?: number;
    runAfter?: Date;
    maxAttempts?: number;
    requestId?: string;
  },
): Promise<{ id: string; created: boolean }> {
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO billing.jobs (job_key, type, payload, payload_version, run_after, max_attempts, request_id)
     VALUES ($1, $2, $3, $4, coalesce($5, now()), $6, $7)
     ON CONFLICT (job_key) DO NOTHING RETURNING id`,
    [
      job.key,
      job.type,
      JSON.stringify(job.payload),
      job.payloadVersion ?? 1,
      job.runAfter ?? null,
      job.maxAttempts ?? 5,
      job.requestId ?? null,
    ],
  );
  const id = inserted.rows[0]?.id;
  if (id !== undefined) return { id, created: true };
  const existing = await db.query<{ id: string }>(
    'SELECT id FROM billing.jobs WHERE job_key = $1',
    [job.key],
  );
  const existingId = existing.rows[0]?.id;
  if (existingId === undefined) throw new Error('job key conflict without an existing job');
  return { id: existingId, created: false };
}

/** Claims the next due job (optionally of the given types), or returns null. */
export async function claimJob(
  db: Queryable,
  options: { workerId: string; leaseSeconds: number; types?: readonly string[] },
): Promise<ClaimedJob | null> {
  const r = await db.query<JobRow>(
    `WITH next AS (
       SELECT id FROM billing.jobs
        WHERE status = 'QUEUED' AND run_after <= now()
          AND ($3::text[] IS NULL OR type = ANY ($3::text[]))
        ORDER BY run_after, id
        FOR UPDATE SKIP LOCKED
        LIMIT 1)
     UPDATE billing.jobs j
        SET status = 'RUNNING', attempt = j.attempt + 1, lease_token = gen_random_uuid(),
            lease_until = now() + make_interval(secs => $2), claimed_by = $1
       FROM next WHERE j.id = next.id
     RETURNING j.id, j.job_key, j.type, j.payload, j.payload_version, j.attempt, j.max_attempts,
               j.lease_token, j.lease_until, j.request_id`,
    [options.workerId.slice(0, 100), options.leaseSeconds, options.types ?? null],
  );
  const row = r.rows[0];
  if (row === undefined) return null;
  return {
    id: row.id,
    jobKey: row.job_key,
    type: row.type,
    payload: row.payload,
    payloadVersion: row.payload_version,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    leaseToken: row.lease_token,
    leaseUntil: row.lease_until,
    requestId: row.request_id,
  };
}

/** Extends a live lease (heartbeat). False if the lease was lost. */
export async function extendLease(
  db: Queryable,
  lease: JobLease,
  leaseSeconds: number,
): Promise<boolean> {
  const r = await db.query(
    `UPDATE billing.jobs SET lease_until = now() + make_interval(secs => $3)
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
    [lease.id, lease.leaseToken, leaseSeconds],
  );
  return r.rowCount === 1;
}

/** Marks the job done. False means the lease was lost: another worker owns it now. */
export async function completeJob(db: Queryable, lease: JobLease): Promise<boolean> {
  const r = await db.query(
    `UPDATE billing.jobs
        SET status = 'SUCCEEDED', finished_at = now(), lease_token = NULL, lease_until = NULL,
            last_error_code = NULL, last_error_summary = NULL
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
    [lease.id, lease.leaseToken],
  );
  return r.rowCount === 1;
}

/** Backoff before retry `attempt` (1-based): 30s doubling, capped at 1 hour, ±20% jitter. */
export function retryDelaySeconds(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(30 * 2 ** Math.max(0, attempt - 1), 3600);
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** Error text stored on a job: single line, printable, bounded. Never put secrets here. */
export function sanitizeErrorSummary(summary: string): string {
  const printable = Array.from(summary, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : ch;
  }).join('');
  return printable.replace(/ {2,}/g, ' ').trim().slice(0, 500);
}

/**
 * Records a failed attempt. Retryable failures are requeued with backoff until
 * max_attempts, then FAILED. An unknown outcome (the external effect may have happened)
 * goes to REVIEW. Returns the new status, or null if the lease was lost.
 */
export async function failJob(
  db: Queryable,
  lease: JobLease,
  failure: { code: string; summary: string; retryable: boolean; outcomeUnknown?: boolean },
  random: () => number = Math.random,
): Promise<JobStatus | null> {
  const current = await db.query<{ attempt: number; max_attempts: number }>(
    `SELECT attempt, max_attempts FROM billing.jobs
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING' FOR UPDATE`,
    [lease.id, lease.leaseToken],
  );
  const job = current.rows[0];
  if (job === undefined) return null;
  const status: JobStatus =
    failure.outcomeUnknown === true
      ? 'REVIEW'
      : failure.retryable && job.attempt < job.max_attempts
        ? 'QUEUED'
        : 'FAILED';
  const r = await db.query(
    `UPDATE billing.jobs
        SET status = $3::varchar, lease_token = NULL, lease_until = NULL,
            run_after = CASE WHEN $3::varchar = 'QUEUED' THEN now() + make_interval(secs => $4) ELSE run_after END,
            finished_at = CASE WHEN $3::varchar = 'FAILED' THEN now() ELSE NULL END,
            last_error_code = $5, last_error_summary = $6
      WHERE id = $1 AND lease_token = $2 AND status = 'RUNNING'`,
    [
      lease.id,
      lease.leaseToken,
      status,
      retryDelaySeconds(job.attempt, random),
      failure.code.slice(0, 100),
      sanitizeErrorSummary(failure.summary),
    ],
  );
  return r.rowCount === 1 ? status : null;
}

/**
 * Returns jobs whose lease expired (a crashed or stuck worker) to the queue, or to REVIEW
 * when attempts are exhausted or the type's effects can't safely be repeated.
 */
export async function reclaimExpiredLeases(
  db: Queryable,
  options: { reviewTypes?: readonly string[] } = {},
): Promise<number> {
  const r = await db.query(
    `UPDATE billing.jobs
        SET status = CASE WHEN attempt >= max_attempts OR type = ANY ($1::text[]) THEN 'REVIEW' ELSE 'QUEUED' END,
            lease_token = NULL, lease_until = NULL,
            last_error_code = 'LEASE_EXPIRED', last_error_summary = 'The worker lease expired before completion.'
      WHERE status = 'RUNNING' AND lease_until < now()`,
    [options.reviewTypes ?? []],
  );
  return r.rowCount ?? 0;
}
