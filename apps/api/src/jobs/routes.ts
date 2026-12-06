import type { Logger } from '@billing/shared';
import { Job, JobQuery, dataEnvelope } from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { audit, iso, withTransaction } from '../lib/db.js';

const IdParams = z.strictObject({ id: z.uuid() });
const requestIdOf = (res: Response) => String(res.locals.requestId);

interface JobRow {
  id: string;
  type: string;
  status: z.output<typeof Job>['status'];
  attempt: number;
  max_attempts: number;
  run_after: Date;
  last_error_code: string | null;
  last_error_summary: string | null;
  invoice_id: string | null;
  updated_at: Date;
}
const COLUMNS = `id, type, status, attempt, max_attempts, run_after, last_error_code, last_error_summary,
                 payload->>'invoiceId' AS invoice_id, updated_at`;
const toJob = (r: JobRow): z.input<typeof Job> => ({
  id: r.id,
  type: r.type,
  status: r.status,
  attempt: r.attempt,
  maxAttempts: r.max_attempts,
  runAfter: iso(r.run_after) ?? '',
  lastErrorCode: r.last_error_code,
  lastErrorSummary: r.last_error_summary,
  invoiceId: r.invoice_id,
  updatedAt: iso(r.updated_at) ?? '',
});

/**
 * Job status and review (IMP-18; BSD-006 §16 "terminal failure visible to authorized
 * users"). Finance/Admin (invoice.issue) see jobs and may requeue one held for REVIEW
 * after checking the outside world (e.g. the IRP portal). Finished jobs are history.
 */
export function registerJobRoutes(router: Router, deps: { pool: pg.Pool; logger: Logger }): void {
  const { pool, logger } = deps;
  router.get('/jobs', requirePermission('invoice.issue'), async (req, res) => {
    const q = parseRequest(JobQuery, 'query', req.query);
    const r = await pool.query<JobRow>(
      `SELECT ${COLUMNS} FROM billing.jobs WHERE ($1::text IS NULL OR status = $1) ORDER BY updated_at DESC, id LIMIT 100`,
      [q.status ?? null],
    );
    sendContract(res, logger, dataEnvelope(z.array(Job)), {
      data: r.rows.map(toJob),
      requestId: requestIdOf(res),
    });
  });
  router.get('/jobs/:id', requirePermission('invoice.issue'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const row = (
      await pool.query<JobRow>(`SELECT ${COLUMNS} FROM billing.jobs WHERE id = $1`, [id])
    ).rows[0];
    if (row === undefined) throw new ApiError('NOT_FOUND');
    sendContract(res, logger, dataEnvelope(Job), { data: toJob(row), requestId: requestIdOf(res) });
  });
  router.post('/jobs/:id/retry', requirePermission('invoice.issue'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const row = await withTransaction(pool, async (c) => {
      const r = await c.query<JobRow>(
        `UPDATE billing.jobs SET status = 'QUEUED', run_after = now() WHERE id = $1 AND status = 'REVIEW' RETURNING ${COLUMNS}`,
        [id],
      );
      const updated = r.rows[0];
      if (updated === undefined) {
        const exists = await c.query('SELECT 1 FROM billing.jobs WHERE id = $1', [id]);
        if (exists.rowCount === 0) throw new ApiError('NOT_FOUND');
        throw new ApiError('VALIDATION_FAILED', {
          fields: [
            {
              path: 'body',
              code: 'not_in_review',
              message: 'Only jobs held for review can be requeued',
            },
          ],
        });
      }
      await audit(c, {
        actorId: principalOf(res).userId,
        action: 'job.requeued',
        entityType: 'job',
        entityId: id,
        requestId: requestIdOf(res),
        summary: { type: updated.type, lastErrorCode: updated.last_error_code },
      });
      return updated;
    });
    sendContract(res, logger, dataEnvelope(Job), { data: toJob(row), requestId: requestIdOf(res) });
  });
}
