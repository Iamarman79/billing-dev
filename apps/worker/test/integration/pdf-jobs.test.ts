import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRuntimePool, enqueueJob } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { TEMPLATE_VERSION } from '@billing/invoice-templates';
import { createLogger } from '@billing/shared';
import { createFieldCipher, createLocalObjectStore } from '@billing/shared/server';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createJobProcessor } from '../../src/jobs/processor.js';
import { pdfHandler } from '../../src/pdf/pdf-handler.js';
import { type PdfRenderer, createPdfRenderer } from '../../src/pdf/renderer.js';

/**
 * IMP-19 acceptance: "200 lines visible; issued PDF exact totals; retries no new invoice;
 * block arbitrary remote assets" (SR-07; AT-11/22). Real PostgreSQL, real Chromium.
 */
function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

describe('worker: invoice PDFs', () => {
  let db: TestDatabase;
  let api: pg.Pool;
  let worker: pg.Pool;
  let dir: string;
  const renderer = createPdfRenderer();
  const cipher = createFieldCipher(randomBytes(32).toString('base64'));
  const logger = createLogger({ service: 'worker', sink: () => undefined });
  const ids = { user: '', reg: '', version: '', client: '', seq: '' };
  let ordinal = 0;

  const run = (r: PdfRenderer = renderer) =>
    createJobProcessor({
      pool: worker,
      logger,
      workerId: 'pdf-test',
      handlers: {
        'invoice.pdf': pdfHandler({ store: createLocalObjectStore(dir), renderer: r, cipher }),
      },
      random: () => 0.5,
    }).tick();

  /** An issued invoice (as TX-01 leaves it) with an n-line snapshot and a queued PDF. */
  async function issued(lines: number, state: 'ISSUED' | 'STATUTORY_PENDING' = 'ISSUED') {
    const c = await api.connect();
    try {
      await c.query('BEGIN');
      const id =
        (
          await c.query<{ id: string }>(
            `INSERT INTO billing.invoices (created_by, client_id, registration_id, company_version_id, currency, issue_date)
           VALUES ($1, $2, $3, $4, 'INR', '2026-12-03') RETURNING id`,
            [ids.user, ids.client, ids.reg, ids.version],
          )
        ).rows[0]?.id ?? '';
      await c.query(`UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = $1`, [id]);
      await c.query(`UPDATE billing.invoices SET state = 'APPROVED' WHERE id = $1`, [id]);
      ordinal += 1;
      const number = `INV/26-27/${String(ordinal).padStart(4, '0')}`;
      await c.query(
        `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, invoice_id)
         VALUES ($1, $2, '2026-27', $3, $4, $5, $6)`,
        [ids.seq, ids.reg, ordinal, number, state === 'ISSUED' ? 'ISSUED' : 'RESERVED', id],
      );
      const total = `${String(118 * lines)}.00`;
      const payload = {
        schemaVersion: 1,
        document: {
          number,
          type: 'TAX_INVOICE',
          supplyType: 'INTRA_STATE',
          issueDate: '2026-12-03',
          dueDate: '2026-12-18',
          placeOfSupply: '27',
          reverseCharge: false,
          currency: 'INR',
          reference: null,
          notes: null,
          declaration: null,
        },
        supplier: {
          legalName: 'Synthetic Billing Pvt Ltd',
          displayName: null,
          address: { line1: '1 Road', city: 'Pune', country: 'IN' },
          email: null,
          phone: null,
          website: null,
          gstin: '27AAPFU0939F1ZV',
          stateCode: '27',
        },
        recipient: {
          name: 'Acme Synthetic',
          legalName: null,
          country: 'IN',
          taxId: null,
          billingAddress: null,
          contact: null,
        },
        lines: Array.from({ length: lines }, (_, i) => ({
          position: i + 1,
          description: `Design work, line ${String(i + 1)}`,
          sacHsn: '998391',
          unit: 'SERVICE',
          quantity: '1',
          unitPrice: '100',
          lineDiscount: '0.00',
          allocatedDiscount: '0.00',
          taxable: '100.00',
          taxTotal: '18.00',
          lineTotal: '118.00',
          taxes: [
            { code: 'CGST', rate: '9', amount: '9.00' },
            { code: 'SGST', rate: '9', amount: '9.00' },
          ],
        })),
        totals: {
          gross: `${String(100 * lines)}.00`,
          lineDiscount: '0.00',
          documentDiscount: '0.00',
          taxable: `${String(100 * lines)}.00`,
          taxTotal: `${String(18 * lines)}.00`,
          rounding: '0.00',
          total,
        },
        taxBreakdown: [
          { code: 'CGST', rate: '9', amount: `${String(9 * lines)}.00` },
          { code: 'SGST', rate: '9', amount: `${String(9 * lines)}.00` },
        ],
        bank: {
          label: 'Main',
          holder: 'Synthetic Billing Pvt Ltd',
          bankName: 'Test Bank',
          maskedAccount: 'XXXX9012',
          accountCiphertext: cipher.encrypt('123456789012'),
          ifsc: 'TEST0001234',
          swift: null,
          currency: 'INR',
        },
      };
      await c.query(
        `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_total)
         VALUES ($1, 1, $2, $3, 'billing-engine/1', 'HALF_UP_COMPONENT', $4, 0, 0, $4, $5, $6, 'INR', 'INR', 1, $6)`,
        [id, JSON.stringify(payload), 'd'.repeat(64), 100 * lines, 18 * lines, 118 * lines],
      );
      if (state === 'ISSUED') {
        await c.query(
          `UPDATE billing.invoices SET state = 'ISSUED', issued_at = now() WHERE id = $1`,
          [id],
        );
      } else {
        await c.query(
          `INSERT INTO billing.invoice_registrations (invoice_id, document_number_id, provider, request_hash)
           SELECT $1, id, 'irp', $2 FROM billing.document_numbers WHERE invoice_id = $1`,
          [id, 'd'.repeat(64)],
        );
        await c.query(`UPDATE billing.invoices SET state = 'STATUTORY_PENDING' WHERE id = $1`, [
          id,
        ]);
      }
      await c.query(
        `INSERT INTO billing.documents (kind, invoice_id, generation, status) VALUES ('INVOICE_PDF', $1, 1, 'QUEUED')`,
        [id],
      );
      await enqueueJob(c, {
        key: `invoice.pdf:${id}:1`,
        type: 'invoice.pdf',
        payload: { invoiceId: id, generation: 1 },
        requestId: randomUUID(),
        maxAttempts: 3,
      });
      await c.query('COMMIT');
      return { id, number, total };
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

  const doc = async (invoiceId: string) =>
    (
      await worker.query<{
        status: string;
        object_key: string | null;
        sha256: string | null;
        size_bytes: string | null;
        template_version_id: string | null;
        error_code: string | null;
      }>(
        `SELECT status, object_key, sha256, size_bytes, template_version_id, error_code FROM billing.documents WHERE invoice_id = $1 AND generation = 1`,
        [invoiceId],
      )
    ).rows[0];

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'billing-objects-'));
    db = await createTestDatabase(adminUrl);
    const pool = (url: string, name: string) =>
      createRuntimePool({
        url,
        applicationName: name,
        production: false,
        variableName: 'DATABASE_URL',
      });
    api = pool(db.urls.api, 'imp19-api');
    worker = pool(db.urls.worker, 'imp19-worker');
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
          `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from)
         VALUES ('MH', 'Maharashtra', 'IN_GST', '27AAPFU0939F1ZV', '27', 'IN', '2026-04-01') RETURNING id`,
        )
      ).rows[0]?.id ?? '';
    await api.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    ids.version =
      (
        await api.query<{ id: string }>(
          `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by) VALUES (1, 'Synthetic Pvt Ltd', '{"line1":"1 Road","city":"Pune","country":"IN"}', 'IN', $1) RETURNING id`,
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
  afterAll(async () => {
    await renderer.close();
    await Promise.all([api.end(), worker.end()]);
    await db.drop();
    await rm(dir, { recursive: true, force: true });
  });

  it('renders a 200-line invoice to a private, checksummed, multi-page A4 PDF', async () => {
    const inv = await issued(200);
    expect(await run()).toBe(1);
    const d = await doc(inv.id);
    expect(d).toMatchObject({
      status: 'READY',
      object_key: `invoices/${inv.id}/invoice-1.pdf`,
      error_code: null,
    });
    const bytes = await readFile(path.join(dir, d?.object_key ?? ''));
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(d?.sha256);
    expect(Number(d?.size_bytes)).toBe(bytes.byteLength);
    const pages = bytes.toString('latin1').match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
    expect(pages).toBeGreaterThanOrEqual(5); // 200 lines flow across pages, none clipped
    const tpl = await worker.query<{ version: number }>(
      'SELECT version FROM billing.template_versions WHERE id = $1',
      [d?.template_version_id],
    );
    expect(tpl.rows[0]?.version).toBe(TEMPLATE_VERSION);
  });

  it('a failed render retries the same document; the invoice and number never change', async () => {
    const inv = await issued(2);
    let calls = 0;
    const flaky: PdfRenderer = {
      render: (html, label) => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error('chromium crashed'))
          : renderer.render(html, label);
      },
      close: () => Promise.resolve(),
    };
    await run(flaky);
    expect(await doc(inv.id)).toMatchObject({ status: 'QUEUED', error_code: 'RENDER_FAILED' });
    await worker.query(`UPDATE billing.jobs SET run_after = now() WHERE job_key = $1`, [
      `invoice.pdf:${inv.id}:1`,
    ]);
    await run(flaky);
    expect((await doc(inv.id))?.status).toBe('READY');
    const n = await worker.query<{ number: string; state: string }>(
      `SELECT dn.number, i.state FROM billing.invoices i JOIN billing.document_numbers dn ON dn.invoice_id = i.id WHERE i.id = $1`,
      [inv.id],
    );
    expect(n.rows).toEqual([{ number: inv.number, state: 'ISSUED' }]);
    expect((await worker.query('SELECT 1 FROM billing.document_numbers')).rowCount).toBe(ordinal); // no extra numbers
  });

  it('produces nothing while statutory registration is pending', async () => {
    const inv = await issued(1, 'STATUTORY_PENDING');
    await run();
    expect(await doc(inv.id)).toMatchObject({
      status: 'FAILED',
      error_code: 'NOT_ISSUED',
      object_key: null,
    });
  });

  it('blocks every remote request from the page', async () => {
    const r = await renderer.render(
      '<!doctype html><html><body><img src="https://example.com/track.png"><link rel="stylesheet" href="http://example.com/x.css">Hi</body></html>',
      'test',
    );
    expect(r.blockedRequests).toBeGreaterThanOrEqual(2);
    expect(r.pages).toBe(1);
  });
});
