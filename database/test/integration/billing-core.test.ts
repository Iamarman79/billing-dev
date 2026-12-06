import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDatabase } from '../../src/testing/index.js';
import { DENIED, newTestDatabase, sqlState } from './helpers.js';

/**
 * M02a billing core (IMP-11: "FKs, precision and profile version tests ... owner checks";
 * BSD-006 §08–10, §15–16, §19 DB-06/10; SR-04/05, SR-X02/X03; AT-04/05/22/23).
 * Runs as the API identity unless a test needs the owner.
 */
describe('M02a billing core', () => {
  let db: TestDatabase;
  let api: pg.Client;
  let userId = '';
  let registrationId = '';
  let companyVersionId = '';
  let clientId = '';
  let serviceId = '';

  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => {
    const r = await api.query<T>(sql, params);
    const row = r.rows[0];
    if (row === undefined) throw new Error(`no row: ${sql}`);
    return row;
  };

  /** Creates a profile with components as a draft, then (optionally) approves it. */
  async function profile(
    key: string,
    opts: {
      version?: number;
      jurisdiction?: string;
      treatment?: string;
      from?: string;
      to?: string | null;
      components?: [string, string][];
      approve?: boolean;
    } = {},
  ): Promise<{ id: string; components: string[] }> {
    const p = await one<{ id: string }>(
      `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, effective_to, reason, rounding_policy)
       VALUES ($1, $2, $3, $4, 'INVOICE', $5, $6, 'Synthetic test rule', 'HALF_UP_COMPONENT') RETURNING id`,
      [
        key,
        opts.version ?? 1,
        opts.jurisdiction ?? 'IN_GST',
        opts.treatment ?? 'TAXABLE',
        opts.from ?? '2026-04-01',
        opts.to ?? null,
      ],
    );
    const components: string[] = [];
    let ordinal = 1;
    for (const [code, rate] of opts.components ?? [
      ['CGST', '9'],
      ['SGST', '9'],
    ]) {
      const c = await one<{ id: string }>(
        `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.id, code, rate, ordinal++],
      );
      components.push(c.id);
    }
    if (opts.approve !== false) {
      await api.query(
        `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
        [p.id, userId],
      );
    }
    return { id: p.id, components };
  }

  const draftInvoice = async () =>
    (
      await one<{ id: string }>(
        `INSERT INTO billing.invoices (created_by) VALUES ($1) RETURNING id`,
        [userId],
      )
    ).id;

  beforeAll(async () => {
    db = await newTestDatabase();
    api = await db.connect('api');
    userId = (
      await one<{ id: string }>(
        `INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, 'finance@example.test', 'Synthetic Finance') RETURNING id`,
        [randomUUID()],
      )
    ).id;
    registrationId = (
      await one<{ id: string }>(
        `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from)
         VALUES ('MH', 'Maharashtra', 'IN_GST', '27AAPFU0939F1ZV', '27', 'IN', '2026-04-01') RETURNING id`,
      )
    ).id;
    await api.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    companyVersionId = (
      await one<{ id: string }>(
        `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by)
         VALUES (1, 'Synthetic Pvt Ltd', '{"line1":"1 Road","city":"Pune","country":"IN"}', 'IN', $1) RETURNING id`,
        [userId],
      )
    ).id;
    clientId = (
      await one<{ id: string }>(
        `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by)
         VALUES ('Acme Synthetic', 'IN', 'UNREGISTERED', 'INR', $1) RETURNING id`,
        [userId],
      )
    ).id;
    serviceId = (
      await one<{ id: string }>(
        `INSERT INTO billing.services (name, description, unit, default_price, currency, created_by)
         VALUES ('Design', '', 'SERVICE', 10000, 'INR', $1) RETURNING id`,
        [userId],
      )
    ).id;
  });
  afterAll(async () => {
    await api.end();
    await db.drop();
  });

  describe('tax profile versions (BSD-006 §08; DB-06)', () => {
    it('are created as drafts and approved only with a coherent component set', async () => {
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy, status, approved_by, approved_at)
           VALUES ('DIRECT', 1, 'IN_GST', 'TAXABLE', 'INVOICE', '2026-04-01', 'x', 'HALF_UP', 'APPROVED', '${userId}', now())`,
        ),
      ).toBe('23514');
      // A taxable profile needs a rate; an exempt one must not charge tax.
      await expect(profile('NO-RATE', { components: [] })).rejects.toMatchObject({ code: '23514' });
      await expect(
        profile('EXEMPT-WITH-TAX', { treatment: 'EXEMPT', components: [['IGST', '18']] }),
      ).rejects.toMatchObject({ code: '23514' });
      const exempt = await profile('EXEMPT', { treatment: 'EXEMPT', components: [] });
      expect(exempt.id).toBeTruthy();
    });

    it('keep foreign VAT and GST apart', async () => {
      await expect(
        profile('VAT-AS-GST', {
          jurisdiction: 'FOREIGN',
          treatment: 'FOREIGN_VAT',
          components: [['IGST', '5']],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        profile('GST-AS-VAT', { components: [['FOREIGN_VAT', '5']] }),
      ).rejects.toMatchObject({ code: '23514' });
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy)
           VALUES ('MIXED', 1, 'IN_GST', 'FOREIGN_VAT', 'INVOICE', '2026-04-01', 'x', 'HALF_UP')`,
        ),
      ).toBe('23514');
    });

    it('are immutable once approved, components included', async () => {
      const p = await profile('GST18');
      expect(
        await sqlState(
          api,
          `UPDATE billing.tax_profiles SET reason = 'changed' WHERE id = '${p.id}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `UPDATE billing.tax_profile_components SET rate = 10 WHERE id = '${p.components[0] ?? ''}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal) VALUES ('${p.id}', 'CESS', 1, 9)`,
        ),
      ).toBe(DENIED);
      const owner = await db.connect('migrator');
      try {
        expect(
          await sqlState(
            owner,
            `UPDATE billing.tax_profiles SET rounding_policy = 'X' WHERE id = '${p.id}'`,
          ),
        ).toBe(DENIED);
      } finally {
        await owner.end();
      }
      expect(await sqlState(api, 'DELETE FROM billing.tax_profiles')).toBe(DENIED);
    });

    it('never overlap for one key; a new version follows the closed one', async () => {
      await expect(profile('GST18', { version: 2, from: '2027-01-01' })).rejects.toMatchObject({
        code: '23P01',
      });
      const v1 = await one<{ id: string }>(
        `SELECT id FROM billing.tax_profiles WHERE profile_key = 'GST18' AND version = 1`,
      );
      // Close version 1, then version 2 starts the next day.
      await api.query(`UPDATE billing.tax_profiles SET effective_to = '2026-12-31' WHERE id = $1`, [
        v1.id,
      ]);
      expect(
        await sqlState(
          api,
          `UPDATE billing.tax_profiles SET effective_to = '2027-06-30' WHERE id = '${v1.id}'`,
        ),
      ).toBe(DENIED); // an end date can only be brought forward
      const v2 = await profile('GST18', { version: 3, from: '2027-01-01' });
      expect(v2.id).toBeTruthy();
      await api.query(`UPDATE billing.tax_profiles SET status = 'RETIRED' WHERE id = $1`, [v1.id]);
      expect(
        await sqlState(
          api,
          `UPDATE billing.tax_profiles SET status = 'APPROVED' WHERE id = '${v1.id}'`,
        ),
      ).toBe(DENIED);
    });
  });

  describe('exchange rates (immutable observations)', () => {
    it('are positive, exact to 12 decimals, 1 for the same currency, and never overwritten', async () => {
      const r = await one<{ id: string; rate: string }>(
        `INSERT INTO billing.exchange_rates (from_currency, to_currency, rate, rate_date, source, purpose, approved_by)
         VALUES ('USD', 'INR', '85.123456789012', '2026-12-01', 'Synthetic test source', 'REPORTING', $1) RETURNING id, rate`,
        [userId],
      );
      expect(r.rate).toBe('85.123456789012');
      const ins = (from: string, to: string, rate: string) =>
        sqlState(
          api,
          `INSERT INTO billing.exchange_rates (from_currency, to_currency, rate, rate_date, source, purpose, approved_by)
           VALUES ('${from}', '${to}', ${rate}, '2026-12-02', 'Synthetic', 'REPORTING', '${userId}')`,
        );
      expect(await ins('USD', 'INR', '0')).toBe('23514');
      expect(await ins('INR', 'INR', '2')).toBe('23514');
      expect(await ins('INR', 'INR', '1')).toBe('OK');
      expect(await ins('USD', 'XXX', '1')).toBe('23503'); // unknown currency
      expect(
        await sqlState(api, `UPDATE billing.exchange_rates SET rate = 86 WHERE id = '${r.id}'`),
      ).toBe(DENIED);
      const owner = await db.connect('migrator');
      try {
        expect(
          await sqlState(owner, `UPDATE billing.exchange_rates SET rate = 86 WHERE id = '${r.id}'`),
        ).toBe(DENIED);
        expect(
          await sqlState(owner, `DELETE FROM billing.exchange_rates WHERE id = '${r.id}'`),
        ).toBe(DENIED);
      } finally {
        await owner.end();
      }
    });
  });

  describe('invoices (BSD-006 §09)', () => {
    it('start as drafts, may be incomplete, and need the legal context to leave DRAFT', async () => {
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoices (created_by, state) VALUES ('${userId}', 'ISSUED')`,
        ),
      ).toBe('23514');
      const id = await draftInvoice();
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = '${id}'`,
        ),
      ).toBe('23514');
      await api.query(
        `UPDATE billing.invoices SET client_id = $2, registration_id = $3, company_version_id = $4, currency = 'INR',
                issue_date = '2026-12-02', due_date = '2026-12-17' WHERE id = $1`,
        [id, clientId, registrationId, companyVersionId],
      );
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET due_date = '2026-12-01' WHERE id = '${id}'`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(api, `UPDATE billing.invoices SET revision = 0 WHERE id = '${id}'`),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = '${id}'`,
        ),
      ).toBe('OK');
      expect(await sqlState(api, 'DELETE FROM billing.invoices')).toBe(DENIED);
    });

    it('refuse archived clients and services', async () => {
      const archived = await one<{ id: string }>(
        `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by, archived_at, archive_reason)
         VALUES ('Gone Synthetic', 'IN', 'UNREGISTERED', 'INR', $1, now(), 'test') RETURNING id`,
        [userId],
      );
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoices (created_by, client_id) VALUES ('${userId}', '${archived.id}')`,
        ),
      ).toBe('23514');
      const gone = await one<{ id: string }>(
        `INSERT INTO billing.services (name, description, unit, default_price, currency, created_by, archived_at)
         VALUES ('Old', '', 'SERVICE', 1, 'INR', $1, now()) RETURNING id`,
        [userId],
      );
      const inv = await draftInvoice();
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position, service_id) VALUES ('${inv}', 1, '${gone.id}')`,
        ),
      ).toBe('23514');
    });

    it('cannot jump from DRAFT to ISSUED (approval, number and snapshot come first; IMP-16)', async () => {
      const id = await draftInvoice();
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoices SET client_id = '${clientId}', registration_id = '${registrationId}',
                  company_version_id = '${companyVersionId}', currency = 'INR', issue_date = '2026-12-02',
                  state = 'ISSUED', issued_at = now() WHERE id = '${id}'`,
        ),
      ).toBe(DENIED);
    });
  });

  describe('lines and tax components (BSD-006 §10)', () => {
    let gst: { id: string; components: string[] };
    let other: { id: string; components: string[] };
    beforeAll(async () => {
      gst = await profile('LINE-GST18');
      other = await profile('LINE-IGST18', { components: [['IGST', '18']] });
    });

    it('keep money exact to 6 decimals and reject overflow', async () => {
      const inv = await draftInvoice();
      const line = await one<{ quantity: string; unit_price: string }>(
        `INSERT INTO billing.invoice_items (invoice_id, position, quantity, unit_price)
         VALUES ($1, 1, '0.333333', '12345678901234.123456') RETURNING quantity, unit_price`,
        [inv],
      );
      expect(line).toEqual({ quantity: '0.333333', unit_price: '12345678901234.123456' });
      const sum = await one<{ s: string }>(
        `SELECT ('0.1'::numeric(20,6) + '0.2'::numeric(20,6))::text AS s`,
      );
      expect(sum.s).toBe('0.300000');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position, unit_price) VALUES ('${inv}', 2, 123456789012345)`,
        ),
      ).toBe('22003'); // more than 14 integer digits
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position, quantity) VALUES ('${inv}', 3, 0)`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position, unit_price) VALUES ('${inv}', 4, -1)`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position, discount_kind, discount_input) VALUES ('${inv}', 5, 'PERCENT', 101)`,
        ),
      ).toBe('23514');
    });

    it('only use approved tax profiles, and copy component code and rate exactly', async () => {
      const draftProfile = await profile('LINE-DRAFT', { approve: false });
      const inv = await draftInvoice();
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position, tax_profile_id) VALUES ('${inv}', 1, '${draftProfile.id}')`,
        ),
      ).toBe('23514');
      const item = await one<{ id: string }>(
        `INSERT INTO billing.invoice_items (invoice_id, position, service_id, tax_profile_id) VALUES ($1, 1, $2, $3) RETURNING id`,
        [inv, serviceId, gst.id],
      );
      const tax = (component: string, code: string, rate: string, ordinal: number) =>
        sqlState(
          api,
          `INSERT INTO billing.invoice_taxes (invoice_item_id, profile_component_id, code, rate, taxable_base, amount, ordinal)
           VALUES ('${item.id}', '${component}', '${code}', ${rate}, 10000, 900, ${String(ordinal)})`,
        );
      expect(await tax(other.components[0] ?? '', 'IGST', '18', 1)).toBe('23514'); // another profile
      expect(await tax(gst.components[0] ?? '', 'CGST', '10', 1)).toBe('23514'); // client-supplied rate
      expect(await tax(gst.components[0] ?? '', 'IGST', '9', 1)).toBe('23514'); // wrong code
      expect(await tax(gst.components[0] ?? '', 'CGST', '9', 1)).toBe('OK');
    });

    it('reconcile line tax_total with its components at commit', async () => {
      const inv = await draftInvoice();
      const write = async (total: string, amounts: string[]) => {
        await api.query('BEGIN');
        try {
          const item = await one<{ id: string }>(
            `INSERT INTO billing.invoice_items (invoice_id, position, tax_profile_id, taxable, tax_total)
             VALUES ($1, (SELECT coalesce(max(position), 0) + 1 FROM billing.invoice_items WHERE invoice_id = $1), $2, 10000, $3) RETURNING id`,
            [inv, gst.id, total],
          );
          let n = 0;
          for (const amount of amounts) {
            await api.query(
              `INSERT INTO billing.invoice_taxes (invoice_item_id, profile_component_id, code, rate, taxable_base, amount, ordinal)
               VALUES ($1, $2, $3, 9, 10000, $4, $5)`,
              [item.id, gst.components[n], n === 0 ? 'CGST' : 'SGST', amount, n + 1],
            );
            n += 1;
          }
          await api.query('COMMIT');
          return 'OK';
        } catch (error) {
          await api.query('ROLLBACK');
          return (error as { code?: string }).code ?? 'UNKNOWN';
        }
      };
      expect(await write('1800', ['900', '900'])).toBe('OK');
      expect(await write('1800', ['900', '899.99'])).toBe('23514');
    });

    it('change only while the invoice is a draft, and can be reordered', async () => {
      const inv = await draftInvoice();
      await api.query(
        `INSERT INTO billing.invoice_items (invoice_id, position, description) VALUES ($1, 1, 'A'), ($1, 2, 'B')`,
        [inv],
      );
      // Swap positions in one transaction (deferrable unique key).
      await api.query('BEGIN');
      await api.query('SET CONSTRAINTS billing.invoice_items_position_uk DEFERRED');
      await api.query(
        `UPDATE billing.invoice_items SET position = CASE position WHEN 1 THEN 2 ELSE 1 END WHERE invoice_id = $1`,
        [inv],
      );
      await api.query('COMMIT');
      const order = await api.query<{ description: string }>(
        `SELECT description FROM billing.invoice_items WHERE invoice_id = $1 ORDER BY position`,
        [inv],
      );
      expect(order.rows.map((r) => r.description)).toEqual(['B', 'A']);
      expect(
        await sqlState(
          api,
          `DELETE FROM billing.invoice_items WHERE invoice_id = '${inv}' AND description = 'B'`,
        ),
      ).toBe('OK');

      await api.query(
        `UPDATE billing.invoices SET client_id = $2, registration_id = $3, company_version_id = $4, currency = 'INR',
                issue_date = '2026-12-02', state = 'PENDING_APPROVAL' WHERE id = $1`,
        [inv, clientId, registrationId, companyVersionId],
      );
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.invoice_items (invoice_id, position) VALUES ('${inv}', 5)`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `UPDATE billing.invoice_items SET description = 'x' WHERE invoice_id = '${inv}'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(api, `DELETE FROM billing.invoice_items WHERE invoice_id = '${inv}'`),
      ).toBe(DENIED);
    });

    it('keep referenced rows: no cascades, even for the owner', async () => {
      const owner = await db.connect('migrator');
      try {
        expect(await sqlState(owner, `DELETE FROM billing.clients WHERE id = '${clientId}'`)).toBe(
          '23503',
        );
        expect(
          await sqlState(owner, `DELETE FROM billing.services WHERE id = '${serviceId}'`),
        ).toBe('23503');
        expect(await sqlState(owner, `DELETE FROM billing.invoices`)).toBe('23503');
      } finally {
        await owner.end();
      }
    });
  });

  describe('documents (owners; BSD-006 §15)', () => {
    it('always have an owner, and a PDF belongs to its invoice', async () => {
      expect(await sqlState(api, `INSERT INTO billing.documents (kind) VALUES ('EVIDENCE')`)).toBe(
        '23514',
      );
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.documents (kind, owner_user_id) VALUES ('INVOICE_PDF', '${userId}')`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.documents (kind, owner_user_id) VALUES ('EVIDENCE', '${userId}')`,
        ),
      ).toBe('OK');
    });

    it('need full metadata when READY, and are never overwritten', async () => {
      const inv = await draftInvoice();
      const doc = await one<{ id: string }>(
        `INSERT INTO billing.documents (kind, invoice_id, status) VALUES ('INVOICE_PDF', $1, 'QUEUED') RETURNING id`,
        [inv],
      );
      expect(
        await sqlState(api, `UPDATE billing.documents SET status = 'READY' WHERE id = '${doc.id}'`),
      ).toBe('23514');
      const worker = await db.connect('worker');
      try {
        // A ready PDF records its template version (IMP-19).
        const tpl = await worker.query<{ id: string }>(
          `INSERT INTO billing.template_versions (template_key, version, asset_manifest, content_hash, renderer_version)
           VALUES ('test-a4', 1, '[]', $1, 'test') RETURNING id`,
          ['c'.repeat(64)],
        );
        expect(
          await sqlState(
            worker,
            `UPDATE billing.documents SET status = 'READY', object_key = 'x/1.pdf', sha256 = '${'a'.repeat(64)}',
                    mime = 'application/pdf', size_bytes = 1, ready_at = now() WHERE id = '${doc.id}'`,
          ),
        ).toBe('23514'); // no template recorded
        await worker.query(
          `UPDATE billing.documents SET status = 'READY', object_key = $2, sha256 = $3, mime = 'application/pdf',
                  size_bytes = 1234, ready_at = now(), template_version_id = $4 WHERE id = $1`,
          [doc.id, `invoices/${inv}/1.pdf`, 'a'.repeat(64), tpl.rows[0]?.id],
        );
        expect(await sqlState(worker, `UPDATE billing.template_versions SET version = 2`)).toBe(
          DENIED,
        );
        expect(
          await sqlState(
            worker,
            `UPDATE billing.documents SET sha256 = '${'b'.repeat(64)}' WHERE id = '${doc.id}'`,
          ),
        ).toBe(DENIED);
        expect(
          await sqlState(
            worker,
            `INSERT INTO billing.documents (kind, invoice_id) VALUES ('INVOICE_PDF', '${inv}')`,
          ),
        ).toBe('23505'); // the worker may queue PDFs (IMP-18), but never a second copy of a generation
      } finally {
        await worker.end();
      }
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.documents (kind, invoice_id) VALUES ('INVOICE_PDF', '${inv}')`,
        ),
      ).toBe('23505'); // same generation
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.documents (kind, invoice_id, generation) VALUES ('INVOICE_PDF', '${inv}', 2)`,
        ),
      ).toBe('OK');
    });
  });

  describe('export authorizations', () => {
    it('need evidence to approve and never overlap', async () => {
      const evidence = await one<{ id: string }>(
        `INSERT INTO billing.documents (kind, owner_user_id) VALUES ('EVIDENCE', $1) RETURNING id`,
        [userId],
      );
      const lut = await one<{ id: string }>(
        `INSERT INTO billing.export_authorizations (registration_id, kind, reference, valid_from, valid_to)
         VALUES ($1, 'LUT', 'AD2704260000001', '2026-04-01', '2027-03-31') RETURNING id`,
        [registrationId],
      );
      expect(
        await sqlState(
          api,
          `UPDATE billing.export_authorizations SET status = 'APPROVED', approved_by = '${userId}', approved_at = now() WHERE id = '${lut.id}'`,
        ),
      ).toBe('23514'); // no evidence
      await api.query(
        `UPDATE billing.export_authorizations SET status = 'APPROVED', evidence_id = $2, approved_by = $3, approved_at = now() WHERE id = $1`,
        [lut.id, evidence.id, userId],
      );
      const second = await one<{ id: string }>(
        `INSERT INTO billing.export_authorizations (registration_id, kind, reference, valid_from, valid_to, evidence_id)
         VALUES ($1, 'LUT', 'AD2704260000002', '2026-10-01', '2027-09-30', $2) RETURNING id`,
        [registrationId, evidence.id],
      );
      expect(
        await sqlState(
          api,
          `UPDATE billing.export_authorizations SET status = 'APPROVED', approved_by = '${userId}', approved_at = now() WHERE id = '${second.id}'`,
        ),
      ).toBe('23P01');
      expect(
        await sqlState(
          api,
          `UPDATE billing.export_authorizations SET reference = 'X' WHERE id = '${lut.id}'`,
        ),
      ).toBe(DENIED);
    });
  });

  describe('idempotency records', () => {
    it('are unique per actor, operation and key, written once, and hidden from support', async () => {
      const ins = (key: string) =>
        sqlState(
          api,
          `INSERT INTO billing.idempotency_records (actor_id, operation, key, request_hash)
           VALUES ('${userId}', 'invoice.issue', '${key}', '${'c'.repeat(64)}')`,
        );
      const key = randomUUID();
      expect(await ins(key)).toBe('OK');
      expect(await ins(key)).toBe('23505');
      await api.query(
        `UPDATE billing.idempotency_records SET result_status = 200, result = '{}', completed_at = now() WHERE key = $1`,
        [key],
      );
      expect(
        await sqlState(
          api,
          `UPDATE billing.idempotency_records SET result_status = 201 WHERE key = '${key}'`,
        ),
      ).toBe(DENIED);
      const support = await db.connect('support');
      try {
        expect(await sqlState(support, 'SELECT * FROM billing.idempotency_records')).toBe(DENIED);
      } finally {
        await support.end();
      }
    });
  });
});
