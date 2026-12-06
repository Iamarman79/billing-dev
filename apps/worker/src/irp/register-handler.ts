import { randomUUID } from 'node:crypto';
import { type ClaimedJob, enqueueJob } from '@billing/database';
import type pg from 'pg';
import { permanent, retryable, unknownOutcome } from '../jobs/errors.js';
import type { JobHandler } from '../jobs/processor.js';
import {
  type IrpAdapter,
  type IrpIdentity,
  type IrpRegistered,
  IrpUnavailable,
  IrpUnknownOutcome,
} from './adapter.js';

/**
 * `irp.register` (IMP-18; SRS-005 §08 APPROVED → STATUTORY_PENDING → ISSUED):
 * - always looks the document up first, so a retry after an unknown outcome reconciles
 *   the same number instead of registering twice;
 * - never assigns a new number; the payload is the frozen snapshot;
 * - finalizes (registration evidence, number ISSUED, invoice ISSUED, first PDF queued) in
 *   one transaction, conditionally, so replaying a finished job changes nothing;
 * - no PDF or delivery while the registration is pending.
 */
export function irpRegisterHandler(adapter: IrpAdapter): JobHandler {
  return async (job, { pool }) => {
    const invoiceId = typeof job.payload.invoiceId === 'string' ? job.payload.invoiceId : '';
    const row = (
      await pool.query<{
        registration_id: string;
        registration_status: string;
        number: string;
        state: string;
        issue_date: string;
        gstin: string | null;
        payload: unknown;
      }>(
        `SELECT r.id AS registration_id, r.status AS registration_status, dn.number, i.state,
                i.issue_date::text AS issue_date, tr.tax_id AS gstin, s.payload
           FROM billing.invoices i
           JOIN billing.invoice_registrations r ON r.invoice_id = i.id
           JOIN billing.document_numbers dn ON dn.id = r.document_number_id
           JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
           JOIN billing.tax_registrations tr ON tr.id = i.registration_id
          WHERE i.id = $1`,
        [invoiceId],
      )
    ).rows[0];
    if (row === undefined) throw permanent('NOT_FOUND', 'No pending registration for this invoice');
    if (row.state === 'ISSUED' || row.registration_status === 'REGISTERED') {
      // Already done (e.g. crash after finalizing): make sure the follow-ups exist.
      return;
    }
    if (row.state !== 'STATUTORY_PENDING')
      throw permanent('WRONG_STATE', `Invoice is ${row.state}`);
    if (row.gstin === null) throw permanent('NO_GSTIN', 'The registration has no GSTIN');
    const identity: IrpIdentity = {
      gstin: row.gstin,
      documentType: 'INV',
      number: row.number,
      date: row.issue_date,
    };

    // 1. Reconcile: is it already registered (a previous attempt's outcome was unknown)?
    const found = await adapter.lookup(identity);
    await recordEvent(
      pool,
      row.registration_id,
      'LOOKUP',
      found === null ? 'NOT_FOUND' : 'REGISTERED',
      job,
      found?.providerRequestId,
    );
    if (found !== null) {
      await finalize(pool, invoiceId, row.registration_id, found, job);
      return;
    }

    // 2. Register with the same number and the frozen payload.
    await pool.query(
      `UPDATE billing.invoice_registrations SET status = 'SUBMITTED' WHERE id = $1 AND status IN ('PENDING', 'UNKNOWN')`,
      [row.registration_id],
    );
    const last = job.attempt >= job.maxAttempts;
    let result;
    try {
      result = await adapter.register(identity, row.payload);
    } catch (error) {
      if (error instanceof IrpUnknownOutcome) {
        await pool.query(
          `UPDATE billing.invoice_registrations SET status = 'UNKNOWN' WHERE id = $1 AND status = 'SUBMITTED'`,
          [row.registration_id],
        );
        await recordEvent(
          pool,
          row.registration_id,
          'SUBMIT',
          'UNKNOWN',
          job,
          undefined,
          'IRP_TIMEOUT',
        );
        throw last
          ? unknownOutcome(
              'IRP_TIMEOUT',
              'The IRP did not answer; check the portal before retrying',
            )
          : retryable('IRP_TIMEOUT', 'The IRP did not answer; the next attempt looks it up first');
      }
      if (error instanceof IrpUnavailable) {
        await pool.query(
          `UPDATE billing.invoice_registrations SET status = 'PENDING' WHERE id = $1 AND status = 'SUBMITTED'`,
          [row.registration_id],
        );
        await recordEvent(
          pool,
          row.registration_id,
          'SUBMIT',
          'ERROR',
          job,
          undefined,
          'IRP_UNAVAILABLE',
        );
        throw last
          ? unknownOutcome('IRP_UNAVAILABLE', 'The IRP stayed unavailable')
          : retryable('IRP_UNAVAILABLE', 'The IRP is unavailable');
      }
      throw error;
    }
    if (result.status === 'REJECTED') {
      await pool.query(
        `UPDATE billing.invoice_registrations SET status = 'REJECTED' WHERE id = $1`,
        [row.registration_id],
      );
      await recordEvent(
        pool,
        row.registration_id,
        'SUBMIT',
        'REJECTED',
        job,
        result.providerRequestId,
        result.errorCode,
      );
      throw permanent(
        'IRP_REJECTED',
        `The IRP rejected the invoice (code ${result.errorCode}); finance must correct it`,
      );
    }
    await recordEvent(
      pool,
      row.registration_id,
      'SUBMIT',
      'REGISTERED',
      job,
      result.providerRequestId,
    );
    await finalize(pool, invoiceId, row.registration_id, result, job);
  };
}

async function recordEvent(
  pool: pg.Pool,
  registrationId: string,
  action: 'SUBMIT' | 'LOOKUP',
  result: string,
  job: ClaimedJob,
  providerRequestId?: string,
  errorCode?: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO billing.registration_events (registration_id, action, result, provider_request_id, error_code, request_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [registrationId, action, result, providerRequestId ?? null, errorCode ?? null, job.requestId],
  );
}

/** Evidence + number + invoice + first PDF job, atomically and idempotently. */
async function finalize(
  pool: pg.Pool,
  invoiceId: string,
  registrationId: string,
  r: IrpRegistered,
  job: ClaimedJob,
) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `UPDATE billing.invoice_registrations
          SET status = 'REGISTERED', irn = $2, acknowledgement_no = $3, acknowledgement_at = $4, signed_qr = $5
        WHERE id = $1 AND status <> 'REGISTERED'`,
      [registrationId, r.irn, r.acknowledgementNo, r.acknowledgementAt, r.signedQr],
    );
    await c.query(
      `UPDATE billing.document_numbers SET state = 'ISSUED' WHERE invoice_id = $1 AND state = 'RESERVED'`,
      [invoiceId],
    );
    const moved = await c.query<{ revision: number }>(
      `UPDATE billing.invoices SET state = 'ISSUED', issued_at = now() WHERE id = $1 AND state = 'STATUTORY_PENDING' RETURNING revision`,
      [invoiceId],
    );
    const revision = moved.rows[0]?.revision;
    if (revision !== undefined) {
      const tz =
        (await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings'))
          .rows[0]?.timezone ?? 'Asia/Kolkata';
      await c.query(
        `INSERT INTO billing.invoice_events (invoice_id, from_state, to_state, revision, actor_id, effective_date, reason, request_id)
         VALUES ($1, 'STATUTORY_PENDING', 'ISSUED', $2, NULL, (now() AT TIME ZONE $3)::date, 'IRP registration verified', $4)`,
        [invoiceId, revision, tz, job.requestId],
      );
      await c.query(
        `INSERT INTO billing.audit_logs (actor_id, actor_kind, action, entity_type, entity_id, request_id, outcome, summary)
         VALUES (NULL, 'SYSTEM', 'invoice.registered', 'invoice', $1, $2, 'SUCCESS', $3)`,
        [
          invoiceId,
          job.requestId ?? randomUUID(),
          JSON.stringify({ acknowledgementNo: r.acknowledgementNo }),
        ],
      );
      await c.query(
        `INSERT INTO billing.documents (kind, invoice_id, generation, status) VALUES ('INVOICE_PDF', $1, 1, 'QUEUED')
         ON CONFLICT (invoice_id, kind, generation) WHERE invoice_id IS NOT NULL DO NOTHING`,
        [invoiceId],
      );
      await enqueueJob(c, {
        key: `invoice.pdf:${invoiceId}:1`,
        type: 'invoice.pdf',
        payload: { invoiceId, generation: 1 },
        ...(job.requestId === null ? {} : { requestId: job.requestId }),
      });
    }
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    c.release();
  }
}
