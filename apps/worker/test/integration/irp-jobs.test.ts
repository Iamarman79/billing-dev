import { randomUUID } from 'node:crypto';
import { claimJob, createRuntimePool, enqueueJob } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { createLogger } from '@billing/shared';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MockIrpAdapter } from '../../src/irp/adapter.js';
import { irpRegisterHandler } from '../../src/irp/register-handler.js';
import { createJobProcessor } from '../../src/jobs/processor.js';

/**
 * IMP-18 acceptance: "Crash replay one logical effect; IRP timeout reconciles same number;
 * no delivery while pending" (SR-05.3/X02; AT-07/23). Real PostgreSQL, worker identity.
 */
function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

describe('worker: IRP registration jobs', () => {
  let db: TestDatabase;
  let api: pg.Pool;
  let worker: pg.Pool;
  let irp: MockIrpAdapter;
  const logger = createLogger({ service: 'worker', sink: () => undefined });
  const ids = { user: '', reg: '', version: '', client: '', seq: '' };
  let ordinal = 0;

  const processor = (opts: { leaseSeconds?: number } = {}) =>
    createJobProcessor({
      pool: worker,
      logger,
      workerId: 'test-worker',
      handlers: { 'irp.register': irpRegisterHandler(irp) },
      reviewTypes: ['irp.register'],
      random: () => 0.5,
      ...opts,
    });

  /** The state TX-01 leaves behind for an e-invoice: number RESERVED, snapshot, job. */
  async function pendingEInvoice(): Promise<{ id: string; number: string }> {
    const c = await api.connect();
    try {
      await c.query('BEGIN');
      const inv = await c.query<{ id: string }>(
        `INSERT INTO billing.invoices (created_by, client_id, registration_id, company_version_id, currency, issue_date)
         VALUES ($1, $2, $3, $4, 'INR', '2026-12-03') RETURNING id`,
        [ids.user, ids.client, ids.reg, ids.version],
      );
      const id = inv.rows[0]?.id ?? '';
      await c.query(`UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = $1`, [id]);
      await c.query(`UPDATE billing.invoices SET state = 'APPROVED' WHERE id = $1`, [id]);
      ordinal += 1;
      const number = `INV/26-27/${String(ordinal).padStart(4, '0')}`;
      const n = await c.query<{ id: string }>(
        `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, invoice_id)
         VALUES ($1, $2, '2026-27', $3, $4, $5) RETURNING id`,
        [ids.seq, ids.reg, ordinal, number, id],
      );
      await c.query(
        `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_total)
         VALUES ($1, 1, '{"schemaVersion":1}', $2, 'billing-engine/1', 'HALF_UP_COMPONENT', 10000, 0, 0, 10000, 1800, 11800, 'INR', 'INR', 1, 11800)`,
        [id, 'b'.repeat(64)],
      );
      await c.query(
        `INSERT INTO billing.invoice_registrations (invoice_id, document_number_id, provider, request_hash) VALUES ($1, $2, 'irp', $3)`,
        [id, n.rows[0]?.id, 'b'.repeat(64)],
      );
      await c.query(`UPDATE billing.invoices SET state = 'STATUTORY_PENDING' WHERE id = $1`, [id]);
      await enqueueJob(c, {
        key: `irp.register:${id}`,
        type: 'irp.register',
        payload: { invoiceId: id },
        requestId: randomUUID(),
        maxAttempts: 3,
      });
      await c.query('COMMIT');
      return { id, number };
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

  const state = async (invoiceId: string) => {
    const r = await worker.query<{
      invoice: string;
      number_state: string;
      registration: string;
      irn: string | null;
      job: string;
      attempt: number;
      pdf_jobs: string;
      pdf_docs: string;
      issued_events: string;
    }>(
      `SELECT i.state AS invoice, dn.state AS number_state, r.status AS registration, r.irn,
              j.status AS job, j.attempt,
              (SELECT count(*) FROM billing.jobs p WHERE p.type = 'invoice.pdf' AND p.payload->>'invoiceId' = i.id::text) AS pdf_jobs,
              (SELECT count(*) FROM billing.documents d WHERE d.invoice_id = i.id) AS pdf_docs,
              (SELECT count(*) FROM billing.invoice_events e WHERE e.invoice_id = i.id AND e.to_state = 'ISSUED') AS issued_events
         FROM billing.invoices i
         JOIN billing.document_numbers dn ON dn.invoice_id = i.id
         JOIN billing.invoice_registrations r ON r.invoice_id = i.id
         JOIN billing.jobs j ON j.job_key = 'irp.register:' || i.id::text
        WHERE i.id = $1`,
      [invoiceId],
    );
    const row = r.rows[0];
    if (row === undefined) throw new Error('no state');
    return {
      ...row,
      pdf_jobs: Number(row.pdf_jobs),
      pdf_docs: Number(row.pdf_docs),
      issued_events: Number(row.issued_events),
    };
  };
  const makeDue = (invoiceId: string) =>
    worker.query(`UPDATE billing.jobs SET run_after = now() WHERE job_key = $1`, [
      `irp.register:${invoiceId}`,
    ]);

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    const pool = (url: string, name: string) =>
      createRuntimePool({
        url,
        applicationName: name,
        production: false,
        variableName: 'DATABASE_URL',
      });
    api = pool(db.urls.api, 'imp18-api');
    worker = pool(db.urls.worker, 'imp18-worker');
    ids.user =
      (
        await api.query<{ id: string }>(
          `INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, 'fin@example.test', 'Synthetic') RETURNING id`,
          [randomUUID()],
        )
      ).rows[0]?.id ?? '';
    ids.reg =
      (
        await api.query<{ id: string }>(
          `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from, einvoicing_required)
         VALUES ('MH', 'Maharashtra', 'IN_GST', '27AAPFU0939F1ZV', '27', 'IN', '2026-04-01', true) RETURNING id`,
        )
      ).rows[0]?.id ?? '';
    await api.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    ids.version =
      (
        await api.query<{ id: string }>(
          `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by)
         VALUES (1, 'Synthetic Pvt Ltd', '{"line1":"1 Road","city":"Pune","country":"IN"}', 'IN', $1) RETURNING id`,
          [ids.user],
        )
      ).rows[0]?.id ?? '';
    ids.client =
      (
        await api.query<{ id: string }>(
          `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ('Acme Synthetic', 'IN', 'UNREGISTERED', 'INR', $1) RETURNING id`,
          [ids.user],
        )
      ).rows[0]?.id ?? '';
    ids.seq =
      (
        await api.query<{ id: string }>(
          `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, padding) VALUES ($1, 'INVOICE', '2026-27', 'INV/26-27/', 4) RETURNING id`,
          [ids.reg],
        )
      ).rows[0]?.id ?? '';
  });
  beforeEach(() => {
    irp = new MockIrpAdapter();
  });
  afterAll(async () => {
    await Promise.all([api.end(), worker.end()]);
    await db.drop();
  });

  it('registers, then issues and queues the first PDF in one step', async () => {
    const inv = await pendingEInvoice();
    expect(await processor().tick()).toBe(1);
    const s = await state(inv.id);
    expect(s).toMatchObject({
      invoice: 'ISSUED',
      number_state: 'ISSUED',
      registration: 'REGISTERED',
      job: 'SUCCEEDED',
      pdf_jobs: 1,
      pdf_docs: 1,
      issued_events: 1,
    });
    expect(s.irn).toMatch(/^[0-9a-f]{64}$/);
    const ev = await worker.query<{ actor_id: string | null }>(
      `SELECT actor_id FROM billing.invoice_events WHERE invoice_id = $1 AND to_state = 'ISSUED'`,
      [inv.id],
    );
    expect(ev.rows).toEqual([{ actor_id: null }]); // the worker, not a person
  });

  it('reconciles an IRP timeout with the same number: no second registration', async () => {
    const inv = await pendingEInvoice();
    irp.inject('timeout_after_send'); // registered at the IRP, but we never heard back
    await processor().tick();
    let s = await state(inv.id);
    expect(s).toMatchObject({
      invoice: 'STATUTORY_PENDING',
      registration: 'UNKNOWN',
      job: 'QUEUED',
      pdf_jobs: 0,
    }); // no delivery while pending
    await makeDue(inv.id);
    await processor().tick();
    s = await state(inv.id);
    expect(s).toMatchObject({
      invoice: 'ISSUED',
      registration: 'REGISTERED',
      job: 'SUCCEEDED',
      pdf_jobs: 1,
    });
    expect(irp.registerCalls).toBe(1); // the retry looked it up instead of registering again
    expect(
      (
        await irp.lookup({
          gstin: '27AAPFU0939F1ZV',
          documentType: 'INV',
          number: inv.number,
          date: '2026-12-03',
        })
      )?.irn,
    ).toBe(s.irn);
    const events = await worker.query<{ action: string; result: string }>(
      `SELECT e.action, e.result FROM billing.registration_events e JOIN billing.invoice_registrations r ON r.id = e.registration_id
        WHERE r.invoice_id = $1 ORDER BY e.created_at, e.id`,
      [inv.id],
    );
    expect(events.rows).toEqual([
      { action: 'LOOKUP', result: 'NOT_FOUND' },
      { action: 'SUBMIT', result: 'UNKNOWN' },
      { action: 'LOOKUP', result: 'REGISTERED' },
    ]);
  });

  it('a rejection stops the job and keeps the invoice pending, with no PDF', async () => {
    const inv = await pendingEInvoice();
    irp.inject('reject');
    await processor().tick();
    expect(await state(inv.id)).toMatchObject({
      invoice: 'STATUTORY_PENDING',
      number_state: 'RESERVED',
      registration: 'REJECTED',
      job: 'FAILED',
      pdf_jobs: 0,
    });
  });

  it('sends a job to review when the IRP stays unavailable', async () => {
    const inv = await pendingEInvoice();
    irp.inject('unavailable', 'unavailable', 'unavailable');
    for (let i = 0; i < 3; i++) {
      await processor().tick();
      await makeDue(inv.id);
    }
    expect(await state(inv.id)).toMatchObject({
      invoice: 'STATUTORY_PENDING',
      registration: 'PENDING',
      job: 'REVIEW',
      attempt: 3,
    });
  });

  it('crash replay has one logical effect', async () => {
    const inv = await pendingEInvoice();
    // A worker claims the job, finalizes, then crashes before marking the job done.
    const job = await claimJob(worker, {
      workerId: 'crashing-worker',
      leaseSeconds: 60,
      types: ['irp.register'],
    });
    if (job === null) throw new Error('no job');
    await irpRegisterHandler(irp)(job, { pool: worker, logger });
    await worker.query(
      `UPDATE billing.jobs SET lease_until = now() - interval '1 second' WHERE id = $1`,
      [job.id],
    );
    // The lease expires; registration is not repeatable blindly, so a person reviews it.
    await processor().tick();
    expect((await state(inv.id)).job).toBe('REVIEW');
    // The reviewer requeues it (API, IMP-18): the replay sees the work is done.
    await api.query(`UPDATE billing.jobs SET status = 'QUEUED', run_after = now() WHERE id = $1`, [
      job.id,
    ]);
    await processor().tick();
    expect(await state(inv.id)).toMatchObject({
      invoice: 'ISSUED',
      job: 'SUCCEEDED',
      pdf_jobs: 1,
      pdf_docs: 1,
      issued_events: 1,
    });
    expect(irp.registerCalls).toBe(1);
  });

  it('keeps a long job alive with heartbeats', async () => {
    const inv = await pendingEInvoice();
    const slow = createJobProcessor({
      pool: worker,
      logger,
      workerId: 'slow-worker',
      leaseSeconds: 2,
      handlers: {
        'irp.register': async (job, ctx) => {
          await new Promise((r) => setTimeout(r, 3500)); // longer than the lease
          await irpRegisterHandler(irp)(job, ctx);
        },
      },
    });
    const running = slow.tick();
    await new Promise((r) => setTimeout(r, 2600));
    // Another worker finds nothing to reclaim: the lease was renewed.
    expect(await processor().tick()).toBe(0);
    await running;
    expect(await state(inv.id)).toMatchObject({ invoice: 'ISSUED', job: 'SUCCEEDED' });
  });
});
