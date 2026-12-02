import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDatabase } from '../../src/testing/index.js';
import { DENIED, newTestDatabase, sqlState } from './helpers.js';

/** M01b company + directory constraints (IMP-08/09; SR-02, SR-03; AT-02/03/22). */
describe('M01b company and directory schema', () => {
  let db: TestDatabase;
  let api: pg.Client;
  let userId: string;

  beforeAll(async () => {
    db = await newTestDatabase();
    api = await db.connect('api');
    const u = await api.query<{ id: string }>(
      `INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, 'owner@example.test', 'Owner') RETURNING id`,
      [randomUUID()],
    );
    userId = u.rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await api.end();
    await db.drop();
  });

  const address = `'{"line1":"1 Synthetic Road","city":"Pune","stateCode":"27","postcode":"411001","country":"IN"}'`;

  describe('company versions (SR-02.1; AT-02)', () => {
    it('published versions are immutable, even for the owner', async () => {
      await api.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
      const v = await api.query<{ id: string }>(
        `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by)
         VALUES (1, 'Synthetic Pvt Ltd', ${address}, 'IN', $1) RETURNING id`,
        [userId],
      );
      const id = v.rows[0]?.id ?? '';
      expect(
        await sqlState(
          api,
          `UPDATE billing.company_versions SET status = 'PUBLISHED', published_at = now(), published_by = '${userId}' WHERE id = '${id}'`,
        ),
      ).toBe('OK');
      expect(
        await sqlState(
          api,
          `UPDATE billing.company_versions SET legal_name = 'Changed' WHERE id = '${id}'`,
        ),
      ).toBe(DENIED);
      const owner = await db.connect('migrator');
      try {
        expect(
          await sqlState(
            owner,
            `UPDATE billing.company_versions SET legal_name = 'Changed' WHERE id = '${id}'`,
          ),
        ).toBe(DENIED);
        expect(
          await sqlState(owner, `DELETE FROM billing.company_versions WHERE id = '${id}'`),
        ).toBe(DENIED);
      } finally {
        await owner.end();
      }
      expect(await sqlState(api, `DELETE FROM billing.company_versions`)).toBe(DENIED);
    });

    it('the current pointer may only reference a published version', async () => {
      const draft = await api.query<{ id: string }>(
        `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by)
         VALUES (2, 'Draft Name', ${address}, 'IN', $1) RETURNING id`,
        [userId],
      );
      expect(
        await sqlState(
          api,
          `UPDATE billing.company_settings SET current_version_id = '${draft.rows[0]?.id ?? ''}'`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by) VALUES (3, 'Second draft', ${address}, 'IN', '${userId}')`,
        ),
      ).toBe('23505'); // one draft at a time
    });
  });

  describe('tax registrations', () => {
    const insert = (
      key: string,
      taxId: string | null,
      state: string | null,
      status = 'DRAFT',
      from = '2026-04-01',
    ) =>
      sqlState(
        api,
        `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, status, valid_from, approved_by, approved_at)
         VALUES ('${key}', 'Reg', '${taxId === null ? 'UNREGISTERED' : 'IN_GST'}', ${taxId === null ? 'NULL' : `'${taxId}'`},
                 ${state === null ? 'NULL' : `'${state}'`}, 'IN', '${status}', '${from}',
                 ${status === 'DRAFT' ? 'NULL' : `'${userId}'`}, ${status === 'DRAFT' ? 'NULL' : 'now()'})`,
      );

    it('enforce GSTIN shape and the state-code prefix', async () => {
      expect(await insert('MH-MAIN', '27AAPFU0939F1ZV', '27', 'APPROVED')).toBe('OK');
      expect(await insert('BAD-SHAPE', '27AAPFU0939F1Z', '27')).toBe('23514');
      expect(await insert('BAD-STATE', '27AAPFU0939F1ZV', '29')).toBe('23514');
      expect(await insert('NO-GST', null, null)).toBe('OK');
    });

    it('do not allow overlapping approved periods for the same GSTIN', async () => {
      expect(await insert('MH-DUP', '27AAPFU0939F1ZV', '27', 'APPROVED', '2026-06-01')).toBe(
        '23P01',
      );
    });

    it('approved registrations cannot be rewritten', async () => {
      expect(
        await sqlState(
          api,
          `UPDATE billing.tax_registrations SET tax_id = '29AAPFU0939F1ZT', state_code = '29' WHERE registration_key = 'MH-MAIN'`,
        ),
      ).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `UPDATE billing.tax_registrations SET valid_to = '2027-03-31' WHERE registration_key = 'MH-MAIN'`,
        ),
      ).toBe('OK');
    });
  });

  describe('numbering sequences (no reuse)', () => {
    it('can only move forward and keep their scope', async () => {
      const reg = await api.query<{ id: string }>(
        `SELECT id FROM billing.tax_registrations WHERE registration_key = 'MH-MAIN'`,
      );
      const regId = reg.rows[0]?.id ?? '';
      await api.query(
        `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, next_value, padding)
         VALUES ($1, 'INVOICE', '2026-27', 'INV/26-27/', 10, 4)`,
        [regId],
      );
      expect(await sqlState(api, `UPDATE billing.invoice_sequences SET next_value = 9`)).toBe(
        '23514',
      );
      expect(await sqlState(api, `UPDATE billing.invoice_sequences SET next_value = 11`)).toBe(
        'OK',
      );
      expect(
        await sqlState(api, `UPDATE billing.invoice_sequences SET financial_year = '2027-28'`),
      ).toBe(DENIED);
      expect(await sqlState(api, `UPDATE billing.invoice_sequences SET prefix = 'INV 26'`)).toBe(
        '23514',
      );
      expect(await sqlState(api, `DELETE FROM billing.invoice_sequences`)).toBe(DENIED);
    });
  });

  describe('bank accounts', () => {
    it('store only ciphertext, and support never sees it', async () => {
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.bank_accounts (label, holder, bank_name, account_ciphertext, masked_account, ifsc, currency) VALUES ('Main', 'Synthetic Pvt Ltd', 'Test Bank', '123456789012', 'XXXX9012', 'TEST0001234', 'INR')`,
        ),
      ).toBe('23514'); // plaintext rejected
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.bank_accounts (label, holder, bank_name, account_ciphertext, masked_account, ifsc, currency) VALUES ('Main', 'Synthetic Pvt Ltd', 'Test Bank', 'v1:k:iv:tag:ct', 'XXXX9012', 'TEST0001234', 'INR')`,
        ),
      ).toBe('OK');
      const support = await db.connect('support');
      try {
        expect(await sqlState(support, 'SELECT masked_account FROM billing.bank_accounts')).toBe(
          'OK',
        );
        expect(
          await sqlState(support, 'SELECT account_ciphertext FROM billing.bank_accounts'),
        ).toBe(DENIED);
      } finally {
        await support.end();
      }
    });
  });

  describe('clients and services (SR-03)', () => {
    it('require a tax ID exactly when registered, allow duplicate names, and are never deleted', async () => {
      const ins = (name: string, status: string, taxId: string | null) =>
        sqlState(
          api,
          `INSERT INTO billing.clients (name, country, tax_status, tax_id, default_currency, created_by)
           VALUES ('${name}', 'IN', '${status}', ${taxId === null ? 'NULL' : `'${taxId}'`}, 'INR', '${userId}')`,
        );
      expect(await ins('Acme Synthetic', 'REGISTERED', null)).toBe('23514');
      expect(await ins('Acme Synthetic', 'REGISTERED', '27AAPFU0939F1ZV')).toBe('OK');
      expect(await ins('Acme Synthetic', 'UNREGISTERED', null)).toBe('OK'); // duplicate name allowed
      expect(await sqlState(api, 'DELETE FROM billing.clients')).toBe(DENIED);
      expect(await sqlState(api, 'DELETE FROM billing.services')).toBe(DENIED);
    });

    it('allow one active primary contact per client', async () => {
      const c = await api.query<{ id: string }>(`SELECT id FROM billing.clients LIMIT 1`);
      const id = c.rows[0]?.id ?? '';
      const contact = (primary: boolean) =>
        sqlState(
          api,
          `INSERT INTO billing.client_contacts (client_id, name, is_primary) VALUES ('${id}', 'Contact', ${String(primary)})`,
        );
      expect(await contact(true)).toBe('OK');
      expect(await contact(true)).toBe('23505');
      expect(await contact(false)).toBe('OK');
    });

    it('reject negative prices and invalid SAC/HSN codes', async () => {
      const svc = (price: string, sac: string) =>
        sqlState(
          api,
          `INSERT INTO billing.services (name, unit, default_price, currency, sac_hsn, created_by) VALUES ('Design', 'HOUR', ${price}, 'INR', '${sac}', '${userId}')`,
        );
      expect(await svc('-1', '998311')).toBe('23514');
      expect(await svc('1500.000001', 'ABCD')).toBe('23514');
      expect(await svc('1500.000001', '998311')).toBe('OK');
    });
  });
});
