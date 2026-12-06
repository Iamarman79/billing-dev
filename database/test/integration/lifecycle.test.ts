import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDatabase } from '../../src/testing/index.js';
import { DENIED, newTestDatabase, sqlState } from './helpers.js';

/**
 * M02b lifecycle (IMP-16: "Constraints present on actual DB; frozen rows resist runtime
 * updates; reservations unique"; SR-06/X03; AT-09/10/21/22).
 */
describe('M02b invoice lifecycle', () => {
  let db: TestDatabase;
  let api: pg.Client;
  let worker: pg.Client;
  let owner: pg.Client;
  const ids = {
    user: '',
    reg: '',
    reg2: '',
    version: '',
    client: '',
    seq: '',
    seq2: '',
    creditSeq: '',
  };
  const HASH = 'a'.repeat(64);

  const one = async <T extends object>(
    c: pg.Client,
    sql: string,
    params: unknown[] = [],
  ): Promise<T> => {
    const row = (await c.query<T>(sql, params)).rows[0];
    if (row === undefined) throw new Error(`no row: ${sql}`);
    return row;
  };

  /** A complete draft moved to APPROVED through the allowed path. */
  async function approvedInvoice(): Promise<string> {
    const { id } = await one<{ id: string }>(
      api,
      `INSERT INTO billing.invoices (created_by, client_id, registration_id, company_version_id, currency, issue_date)
       VALUES ($1, $2, $3, $4, 'INR', '2026-12-03') RETURNING id`,
      [ids.user, ids.client, ids.reg, ids.version],
    );
    await api.query(`UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = $1`, [id]);
    await api.query(`UPDATE billing.invoices SET state = 'APPROVED' WHERE id = $1`, [id]);
    return id;
  }

  let ordinal = 0;
  /** Reserve a number, freeze a snapshot and issue, in one transaction (TX-01 shape). */
  async function issue(
    invoiceId: string,
    opts: { snapshot?: boolean; number?: boolean } = {},
  ): Promise<string> {
    await api.query('BEGIN');
    try {
      ordinal += 1;
      if (opts.number !== false)
        await api.query(
          `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, invoice_id)
           VALUES ($1, $2, '2026-27', $3, $4, 'ISSUED', $5)`,
          [ids.seq, ids.reg, ordinal, `INV/26-27/${String(ordinal).padStart(4, '0')}`, invoiceId],
        );
      if (opts.snapshot !== false)
        await api.query(
          `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                  gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_total)
           VALUES ($1, 1, '{"schemaVersion":1}', $2, 'billing-engine/1', 'HALF_UP_COMPONENT', 10000, 0, 0, 10000, 1800, 11800, 'INR', 'INR', 1, 11800)`,
          [invoiceId, HASH],
        );
      await api.query(
        `UPDATE billing.invoices SET state = 'ISSUED', issued_at = now() WHERE id = $1`,
        [invoiceId],
      );
      await api.query('COMMIT');
      return 'OK';
    } catch (error) {
      await api.query('ROLLBACK');
      return (error as { code?: string }).code ?? 'UNKNOWN';
    }
  }

  beforeAll(async () => {
    db = await newTestDatabase();
    api = await db.connect('api');
    worker = await db.connect('worker');
    owner = await db.connect('migrator');
    ids.user = (
      await one<{ id: string }>(
        api,
        `INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, 'fin@example.test', 'Synthetic') RETURNING id`,
        [randomUUID()],
      )
    ).id;
    const reg = async (key: string, gstin: string, state: string) =>
      (
        await one<{ id: string }>(
          api,
          `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from)
           VALUES ($1, $1, 'IN_GST', $2, $3, 'IN', '2026-04-01') RETURNING id`,
          [key, gstin, state],
        )
      ).id;
    ids.reg = await reg('MH', '27AAPFU0939F1ZV', '27');
    ids.reg2 = await reg('KA', '29AAPFU0939F1ZR', '29');
    await api.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    ids.version = (
      await one<{ id: string }>(
        api,
        `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by)
         VALUES (1, 'Synthetic Pvt Ltd', '{"line1":"1 Road","city":"Pune","country":"IN"}', 'IN', $1) RETURNING id`,
        [ids.user],
      )
    ).id;
    ids.client = (
      await one<{ id: string }>(
        api,
        `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by)
         VALUES ('Acme Synthetic', 'IN', 'UNREGISTERED', 'INR', $1) RETURNING id`,
        [ids.user],
      )
    ).id;
    const seq = async (reg: string, type: string, prefix: string) =>
      (
        await one<{ id: string }>(
          api,
          `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, padding)
           VALUES ($1, $2, '2026-27', $3, 4) RETURNING id`,
          [reg, type, prefix],
        )
      ).id;
    ids.seq = await seq(ids.reg, 'INVOICE', 'INV/26-27/');
    ids.seq2 = await seq(ids.reg2, 'INVOICE', 'INV/26-27/');
    ids.creditSeq = await seq(ids.reg, 'CREDIT_NOTE', 'INV/26-27/'); // same prefix: collision test
  });
  afterAll(async () => {
    await Promise.all([api.end(), worker.end(), owner.end()]);
    await db.drop();
  });

  describe('state transitions and frozen content', () => {
    it('follow the allowed graph only', async () => {
      const id = await approvedInvoice();
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = '${id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET state = 'CANCELLED', cancelled_at = now() WHERE id = '${id}'`,
        ),
      ).toBe(DENIED);
      // Reopen (approval revoked) goes back to DRAFT.
      expect(
        await sqlState(api, `UPDATE billing.invoices SET state = 'DRAFT' WHERE id = '${id}'`),
      ).toBe('OK');
    });

    it('freeze content outside DRAFT, lines included', async () => {
      const id = await approvedInvoice();
      expect(
        await sqlState(api, `UPDATE billing.invoices SET notes = 'changed' WHERE id = '${id}'`),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET due_date = '2026-12-31' WHERE id = '${id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position) VALUES ('${id}', 1)`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(owner, `UPDATE billing.invoices SET notes = 'owner too' WHERE id = '${id}'`),
      ).toBe(DENIED);
    });

    it('cannot be issued without an official number and a snapshot (checked at commit)', async () => {
      const a = await approvedInvoice();
      expect(await issue(a, { snapshot: false })).toBe('23514');
      const b = await approvedInvoice();
      expect(await issue(b, { number: false })).toBe('23514');
      const c = await approvedInvoice();
      expect(await issue(c)).toBe('OK');
      expect(
        await sqlState(api, `UPDATE billing.invoices SET state = 'DRAFT' WHERE id = '${c}'`),
      ).toBe(DENIED);
    });
  });

  describe('number registry (reservations unique, never reused)', () => {
    it('keeps each number unique per registration and year, across sequences and types', async () => {
      const a = await approvedInvoice();
      const b = await approvedInvoice();
      const reserve = (seq: string, reg: string, ord: number, number: string, inv: string) =>
        sqlState(
          api,
          `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, invoice_id)
           VALUES ('${seq}', '${reg}', '2026-27', ${String(ord)}, '${number}', '${inv}')`,
        );
      expect(await reserve(ids.seq, ids.reg, 900, 'INV/26-27/0900', a)).toBe('OK');
      expect(await reserve(ids.seq, ids.reg, 900, 'INV/26-27/0901', b)).toBe('23505'); // ordinal reused
      expect(await reserve(ids.seq, ids.reg, 901, 'INV/26-27/0900', b)).toBe('23505'); // number reused
      expect(await reserve(ids.seq, ids.reg, 901, 'INV/26-27/0901', a)).toBe('23505'); // one number per invoice
      // Another registration may use the same text; the scope must match the sequence.
      expect(await reserve(ids.seq2, ids.reg2, 900, 'INV/26-27/0900', b)).toBe('OK');
      const c = await approvedInvoice();
      expect(await reserve(ids.seq, ids.reg2, 902, 'INV/26-27/0902', c)).toBe('23514'); // wrong scope
      expect(await reserve(ids.creditSeq, ids.reg, 903, 'INV/26-27/0903', c)).toBe('23514'); // invoice on a credit sequence
      expect(await reserve(ids.seq, ids.reg, 904, 'INVOICE/2026-27/0904', c)).toBe('23514'); // over 16 characters
    });

    it('never changes a number; VOID is final', async () => {
      const n = await one<{ id: string }>(
        api,
        `SELECT id FROM billing.document_numbers WHERE number = 'INV/26-27/0900' AND registration_id = $1`,
        [ids.reg],
      );
      expect(
        await sqlState(
          api,
          `UPDATE billing.document_numbers SET number = 'INV/26-27/0999' WHERE id = '${n.id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `UPDATE billing.document_numbers SET state = 'VOID' WHERE id = '${n.id}'`,
        ),
      ).toBe('OK');
      expect(
        await sqlState(
          api,
          `UPDATE billing.document_numbers SET state = 'RESERVED' WHERE id = '${n.id}'`,
        ),
      ).toBe(DENIED);
      expect(await sqlState(api, `DELETE FROM billing.document_numbers WHERE id = '${n.id}'`)).toBe(
        DENIED,
      );
      expect(
        await sqlState(owner, `DELETE FROM billing.document_numbers WHERE id = '${n.id}'`),
      ).toBe(DENIED);
    });
  });

  describe('snapshots', () => {
    it('reconcile their totals and are never changed, even by the owner', async () => {
      const id = await approvedInvoice();
      const bad = (cols: string) =>
        sqlState(
          api,
          `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                  gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_total)
           VALUES ('${id}', 1, '{"schemaVersion":1}', '${HASH}', 'v', 'p', ${cols})`,
        );
      expect(await bad(`10000, 0, 0, 10000, 1800, 11801, 'INR', 'INR', 1, 11801`)).toBe('23514'); // total ≠ taxable + tax
      expect(await bad(`10000, 100, 0, 10000, 1800, 11800, 'INR', 'INR', 1, 11800`)).toBe('23514'); // taxable ≠ gross − discounts
      expect(await bad(`10000, 0, 0, 10000, 1800, 11800, 'USD', 'INR', 85, 1003000`)).toBe('23514'); // FX without a rate row
      expect(await issue(id)).toBe('OK');
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoice_snapshots SET total = 1 WHERE invoice_id = '${id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          owner,
          `UPDATE billing.invoice_snapshots SET payload = '{}' WHERE invoice_id = '${id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(owner, `DELETE FROM billing.invoice_snapshots WHERE invoice_id = '${id}'`),
      ).toBe(DENIED);
    });
  });

  describe('approvals and events', () => {
    it('allow one approval per revision, need reasons to return, and are append-only', async () => {
      const id = await approvedInvoice();
      const add = (action: string, revision: number, reason: string | null) =>
        sqlState(
          api,
          `INSERT INTO billing.invoice_approvals (invoice_id, revision, actor_id, action, reason, content_hash, request_id)
           VALUES ('${id}', ${String(revision)}, '${ids.user}', '${action}', ${reason === null ? 'NULL' : `'${reason}'`}, '${HASH}', '${randomUUID()}')`,
        );
      expect(await add('APPROVE', 1, null)).toBe('OK');
      expect(await add('APPROVE', 1, null)).toBe('23505');
      expect(await add('RETURN', 1, null)).toBe('23514');
      expect(await add('RETURN', 1, 'Wrong client address')).toBe('OK');
      expect(await add('APPROVE', 2, null)).toBe('OK');
      await api.query(
        `INSERT INTO billing.invoice_events (invoice_id, from_state, to_state, revision, actor_id, effective_date, request_id)
         VALUES ($1, 'PENDING_APPROVAL', 'APPROVED', 1, $2, '2026-12-03', $3)`,
        [id, ids.user, randomUUID()],
      );
      for (const table of ['invoice_approvals', 'invoice_events']) {
        expect(await sqlState(api, `UPDATE billing.${table} SET revision = 9`)).toBe(DENIED);
        expect(await sqlState(owner, `UPDATE billing.${table} SET revision = 9`)).toBe(DENIED);
        expect(await sqlState(owner, `DELETE FROM billing.${table}`)).toBe(DENIED);
      }
    });
  });

  describe('statutory registration and the worker', () => {
    it('keeps registered evidence immutable; the worker may only finalize lifecycle columns', async () => {
      const id = await approvedInvoice();
      await api.query('BEGIN');
      const num = await one<{ id: string }>(
        api,
        `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, invoice_id)
         VALUES ($1, $2, '2026-27', 950, 'INV/26-27/0950', $3) RETURNING id`,
        [ids.seq, ids.reg, id],
      );
      await api.query(
        `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_total)
         VALUES ($1, 1, '{"schemaVersion":1}', $2, 'v', 'p', 1, 0, 0, 1, 0, 1, 'INR', 'INR', 1, 1)`,
        [id, HASH],
      );
      const reg = await one<{ id: string }>(
        api,
        `INSERT INTO billing.invoice_registrations (invoice_id, document_number_id, provider, request_hash) VALUES ($1, $2, 'mock', $3) RETURNING id`,
        [id, num.id, HASH],
      );
      await api.query(`UPDATE billing.invoices SET state = 'STATUTORY_PENDING' WHERE id = $1`, [
        id,
      ]);
      await api.query('COMMIT');

      // REGISTERED needs the full evidence.
      expect(
        await sqlState(
          worker,
          `UPDATE billing.invoice_registrations SET status = 'REGISTERED' WHERE id = '${reg.id}'`,
        ),
      ).toBe('23514');
      await worker.query(
        `UPDATE billing.invoice_registrations SET status = 'REGISTERED', irn = $2, acknowledgement_no = '112010000000001',
                acknowledgement_at = now(), signed_qr = 'signed.qr.token' WHERE id = $1`,
        [reg.id, 'f'.repeat(64)],
      );
      expect(
        await sqlState(
          worker,
          `UPDATE billing.invoice_registrations SET irn = '${'e'.repeat(64)}' WHERE id = '${reg.id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          worker,
          `UPDATE billing.invoice_registrations SET status = 'PENDING' WHERE id = '${reg.id}'`,
        ),
      ).toBe(DENIED);
      // Finalize: number ISSUED, invoice ISSUED. Anything else is refused to the worker.
      expect(
        await sqlState(
          worker,
          `UPDATE billing.document_numbers SET state = 'ISSUED' WHERE id = '${num.id}'`,
        ),
      ).toBe('OK');
      expect(
        await sqlState(worker, `UPDATE billing.invoices SET notes = 'x' WHERE id = '${id}'`),
      ).toBe(DENIED);
      expect(
        await sqlState(
          worker,
          `UPDATE billing.invoices SET state = 'ISSUED', issued_at = now() WHERE id = '${id}'`,
        ),
      ).toBe('OK');
      expect(
        await sqlState(
          worker,
          `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                  gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_total)
           VALUES ('${id}', 1, '{"schemaVersion":1}', '${HASH}', 'v', 'p', 1, 0, 0, 1, 0, 1, 'INR', 'INR', 1, 1)`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          worker,
          `INSERT INTO billing.invoice_approvals (invoice_id, revision, actor_id, action, content_hash, request_id) VALUES ('${id}', 1, '${ids.user}', 'APPROVE', '${HASH}', '${randomUUID()}')`,
        ),
      ).toBe(DENIED);
    });
  });
});
