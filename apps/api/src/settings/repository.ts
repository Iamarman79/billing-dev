import type {
  BankAccount,
  BankAccountInput,
  CompanySettings,
  CompanyVersion,
  CompanyVersionInput,
  Currency,
  Readiness,
  Sequence,
  SequenceInput,
  TaxRegistration,
  TaxRegistrationInput,
} from '@billing/validation';
import { documentNumberProblem, formatDocumentNumber } from '@billing/validation';
import type pg from 'pg';
import type { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { type Db, assertRevision, audit, dateOnly, pgCode, withTransaction } from '../lib/db.js';
import { type FieldCipher, maskAccountNumber, maskTaxId } from '../lib/field-cipher.js';

/** Company, registration, bank, numbering and readiness persistence (IMP-08; SR-02.1). */

interface VersionRow {
  id: string;
  version: number;
  status: 'DRAFT' | 'PUBLISHED';
  legal_name: string;
  display_name: string | null;
  address: z.infer<typeof CompanyVersion>['address'];
  country: string;
  email: string | null;
  phone: string | null;
  website: string | null;
  updated_at: Date;
  published_at: Date | null;
}

const toVersion = (r: VersionRow): z.input<typeof CompanyVersion> => ({
  id: r.id,
  version: r.version,
  status: r.status,
  legalName: r.legal_name,
  displayName: r.display_name,
  address: r.address,
  country: r.country,
  email: r.email,
  phone: r.phone,
  website: r.website,
  updatedAt: r.updated_at.toISOString(),
  publishedAt: r.published_at?.toISOString() ?? null,
});

interface RegistrationRow {
  id: string;
  registration_key: string;
  label: string;
  jurisdiction: 'IN_GST' | 'UNREGISTERED';
  tax_id: string | null;
  state_code: string | null;
  country: string;
  status: 'DRAFT' | 'APPROVED' | 'RETIRED';
  valid_from: Date;
  valid_to: Date | null;
  revision: number;
}

const toRegistration = (r: RegistrationRow): z.input<typeof TaxRegistration> => ({
  id: r.id,
  registrationKey: r.registration_key,
  label: r.label,
  jurisdiction: r.jurisdiction,
  taxId: r.tax_id,
  stateCode: r.state_code,
  country: r.country,
  status: r.status,
  validFrom: dateOnly(r.valid_from) ?? '',
  validTo: dateOnly(r.valid_to),
  revision: r.revision,
});

interface BankRow {
  id: string;
  label: string;
  holder: string;
  bank_name: string;
  masked_account: string;
  ifsc: string | null;
  swift: string | null;
  currency: string;
  active: boolean;
  revision: number;
}

const toBank = (r: BankRow): z.input<typeof BankAccount> => ({
  id: r.id,
  label: r.label,
  holder: r.holder,
  bankName: r.bank_name,
  maskedAccount: r.masked_account,
  ifsc: r.ifsc,
  swift: r.swift,
  currency: r.currency,
  active: r.active,
  revision: r.revision,
});

interface SequenceRow {
  id: string;
  registration_id: string;
  registration_label: string;
  document_type: z.infer<typeof Sequence>['documentType'];
  financial_year: string;
  prefix: string;
  padding: number;
  next_value: string; // bigint
  revision: number;
}

const toSequence = (r: SequenceRow): z.input<typeof Sequence> => ({
  id: r.id,
  registrationId: r.registration_id,
  registrationLabel: r.registration_label,
  documentType: r.document_type,
  financialYear: r.financial_year,
  prefix: r.prefix,
  padding: r.padding,
  nextValue: Number(r.next_value),
  nextNumber: formatDocumentNumber(r.prefix, Number(r.next_value), r.padding),
  revision: r.revision,
});

const VERSION_COLS = `id, version, status, legal_name, display_name, address, country, email, phone, website, updated_at, published_at`;
const BANK_COLS = `id, label, holder, bank_name, masked_account, ifsc, swift, currency, active, revision`;
const SEQUENCE_SELECT = `
  SELECT s.id, s.registration_id, r.label AS registration_label, s.document_type, s.financial_year,
         s.prefix, s.padding, s.next_value, s.revision
    FROM billing.invoice_sequences s JOIN billing.tax_registrations r ON r.id = s.registration_id`;

/** Indian financial year (April–March) containing `date`, e.g. 2026-27. */
/** Calendar date (YYYY-MM-DD) of an instant in the company's timezone, not UTC. */
export function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** Indian financial year (April–March) of a calendar date, e.g. 2026-04-01 → 2026-27. */
export function financialYearOf(date: Date | string): string {
  const iso = typeof date === 'string' ? date : date.toISOString().slice(0, 10);
  const year = Number(iso.slice(0, 4));
  const y = Number(iso.slice(5, 7)) >= 4 ? year : year - 1;
  return `${String(y)}-${String((y + 1) % 100).padStart(2, '0')}`;
}

export function createSettingsRepository(pool: pg.Pool, cipher: FieldCipher | undefined) {
  async function ensureSettings(c: Db): Promise<void> {
    await c.query(`INSERT INTO billing.company_settings DEFAULT VALUES ON CONFLICT DO NOTHING`);
  }

  async function companySettings(c: Db): Promise<z.input<typeof CompanySettings>> {
    await ensureSettings(c);
    const s = await c.query<{
      timezone: string;
      base_currency: string;
      revision: number;
      current_version_id: string | null;
    }>(
      `SELECT timezone, base_currency, revision, current_version_id FROM billing.company_settings`,
    );
    const row = s.rows[0];
    if (row === undefined) throw new ApiError('INTERNAL_ERROR');
    const versions = await c.query<VersionRow>(
      `SELECT ${VERSION_COLS} FROM billing.company_versions
        WHERE id = $1 OR status = 'DRAFT' ORDER BY version`,
      [row.current_version_id],
    );
    return {
      timezone: row.timezone,
      baseCurrency: row.base_currency,
      revision: row.revision,
      current: ((): z.input<typeof CompanyVersion> | null => {
        const v = versions.rows.find((x) => x.id === row.current_version_id);
        return v === undefined ? null : toVersion(v);
      })(),
      draft: ((): z.input<typeof CompanyVersion> | null => {
        const v = versions.rows.find((x) => x.status === 'DRAFT');
        return v === undefined ? null : toVersion(v);
      })(),
    };
  }

  return {
    companySettings: () => companySettings(pool),

    async updateCompanySettings(
      input: { timezone: string; baseCurrency: string; expectedRevision: number },
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        await ensureSettings(c);
        const cur = await c.query<{ revision: number; base_currency: string }>(
          `SELECT revision, base_currency FROM billing.company_settings FOR UPDATE`,
        );
        assertRevision(cur.rows[0]?.revision ?? 0, input.expectedRevision);
        const enabled = await c.query(
          `SELECT 1 FROM billing.currencies WHERE code = $1 AND enabled`,
          [input.baseCurrency],
        );
        if (enabled.rowCount === 0) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body.baseCurrency',
                code: 'currency_disabled',
                message: 'Choose an enabled currency',
              },
            ],
          });
        }
        await c.query(
          `UPDATE billing.company_settings SET timezone = $1, base_currency = $2, revision = revision + 1, updated_by = $3, updated_at = now()`,
          [input.timezone, input.baseCurrency, actorId],
        );
        await audit(c, {
          actorId,
          action: 'settings.company_settings_updated',
          entityType: 'company',
          entityId: null,
          requestId,
          summary: {
            timezone: input.timezone,
            baseCurrency: input.baseCurrency,
            previousBaseCurrency: cur.rows[0]?.base_currency,
          },
        });
        return companySettings(c);
      });
    },

    /** Creates or replaces the single editable draft (published versions never change). */
    async saveDraft(
      input: z.output<typeof CompanyVersionInput>,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        await ensureSettings(c);
        await c.query(`SELECT 1 FROM billing.company_settings FOR UPDATE`);
        const values = [
          input.legalName,
          input.displayName ?? null,
          JSON.stringify(input.address),
          input.country,
          input.email ?? null,
          input.phone ?? null,
          input.website ?? null,
        ];
        const updated = await c.query(
          `UPDATE billing.company_versions SET legal_name = $1, display_name = $2, address = $3, country = $4,
                  email = $5, phone = $6, website = $7 WHERE status = 'DRAFT' RETURNING id`,
          values,
        );
        if (updated.rowCount === 0) {
          await c.query(
            `INSERT INTO billing.company_versions (version, legal_name, display_name, address, country, email, phone, website, created_by)
             SELECT COALESCE(MAX(version), 0) + 1, $1, $2, $3, $4, $5, $6, $7, $8 FROM billing.company_versions`,
            [...values, actorId],
          );
        }
        await audit(c, {
          actorId,
          action: 'settings.company_draft_saved',
          entityType: 'company',
          entityId: null,
          requestId,
          summary: { legalName: input.legalName },
        });
        return companySettings(c);
      });
    },

    /** Publishes the draft: immutable from now on and used for future documents (AT-02). */
    async publishDraft(actorId: string, requestId: string) {
      return withTransaction(pool, async (c) => {
        await ensureSettings(c);
        await c.query(`SELECT 1 FROM billing.company_settings FOR UPDATE`);
        const draft = await c.query<{ id: string; version: number }>(
          `SELECT id, version FROM billing.company_versions WHERE status = 'DRAFT'`,
        );
        const d = draft.rows[0];
        if (d === undefined) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [{ path: 'body', code: 'no_draft', message: 'There is no draft to publish' }],
          });
        }
        await c.query(
          `UPDATE billing.company_versions SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
          [d.id, actorId],
        );
        await c.query(
          `UPDATE billing.company_settings SET current_version_id = $1, revision = revision + 1, updated_by = $2, updated_at = now()`,
          [d.id, actorId],
        );
        await audit(c, {
          actorId,
          action: 'settings.company_published',
          entityType: 'company_version',
          entityId: d.id,
          requestId,
          summary: { version: d.version },
        });
        return companySettings(c);
      });
    },

    async currencies(onlyEnabled = false): Promise<z.input<typeof Currency>[]> {
      const r = await pool.query<{
        code: string;
        name: string;
        minor_units: number;
        enabled: boolean;
      }>(
        `SELECT code, name, minor_units, enabled FROM billing.currencies ${onlyEnabled ? 'WHERE enabled' : ''} ORDER BY code`,
      );
      return r.rows.map((x) => ({
        code: x.code,
        name: x.name,
        minorUnits: x.minor_units,
        enabled: x.enabled,
      }));
    },

    async setCurrencyEnabled(code: string, enabled: boolean, actorId: string, requestId: string) {
      return withTransaction(pool, async (c) => {
        await ensureSettings(c);
        const base = await c.query<{ base_currency: string }>(
          `SELECT base_currency FROM billing.company_settings`,
        );
        if (!enabled && base.rows[0]?.base_currency === code) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'params.code',
                code: 'base_currency',
                message: 'The company base currency cannot be disabled',
              },
            ],
          });
        }
        const r = await c.query(`UPDATE billing.currencies SET enabled = $2 WHERE code = $1`, [
          code,
          enabled,
        ]);
        if (r.rowCount === 0) throw new ApiError('NOT_FOUND');
        await audit(c, {
          actorId,
          action: 'settings.currency_updated',
          entityType: 'currency',
          entityId: null,
          requestId,
          summary: { code, enabled },
        });
      });
    },

    async registrations(): Promise<z.input<typeof TaxRegistration>[]> {
      const r = await pool.query<RegistrationRow>(
        `SELECT * FROM billing.tax_registrations ORDER BY status, label, id`,
      );
      return r.rows.map(toRegistration);
    },

    async createRegistration(
      input: z.output<typeof TaxRegistrationInput>,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        let row: RegistrationRow;
        try {
          const r = await c.query<RegistrationRow>(
            `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from, valid_to)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [
              input.registrationKey,
              input.label,
              input.jurisdiction,
              input.taxId ?? null,
              input.jurisdiction === 'IN_GST' ? (input.stateCode ?? null) : null,
              input.country,
              input.validFrom,
              input.validTo ?? null,
            ],
          );
          row = r.rows[0] as RegistrationRow;
        } catch (error) {
          if (pgCode(error) === '23505') {
            throw new ApiError('VALIDATION_FAILED', {
              fields: [
                {
                  path: 'body.registrationKey',
                  code: 'duplicate',
                  message: 'This key is already used',
                },
              ],
            });
          }
          throw error;
        }
        await audit(c, {
          actorId,
          action: 'settings.registration_created',
          entityType: 'tax_registration',
          entityId: row.id,
          requestId,
          summary: { key: row.registration_key, taxId: maskTaxId(row.tax_id) },
        });
        return toRegistration(row);
      });
    },

    /** DRAFT → APPROVED (finance-validated registration; D01) or APPROVED → RETIRED. */
    async transitionRegistration(
      id: string,
      to: 'APPROVED' | 'RETIRED',
      expectedRevision: number,
      validTo: string | undefined,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const cur = await c.query<RegistrationRow>(
          `SELECT * FROM billing.tax_registrations WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const row = cur.rows[0];
        if (row === undefined) throw new ApiError('NOT_FOUND');
        assertRevision(row.revision, expectedRevision);
        const allowed =
          (row.status === 'DRAFT' && to === 'APPROVED') ||
          (row.status === 'APPROVED' && to === 'RETIRED');
        if (!allowed) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body',
                code: 'invalid_transition',
                message: `A ${row.status.toLowerCase()} registration cannot become ${to.toLowerCase()}`,
              },
            ],
          });
        }
        if (to === 'RETIRED' && validTo === undefined) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              { path: 'body.validTo', code: 'required', message: 'Enter the last valid date' },
            ],
          });
        }
        let updated: RegistrationRow;
        try {
          const r = await c.query<RegistrationRow>(
            to === 'APPROVED'
              ? `UPDATE billing.tax_registrations SET status = 'APPROVED', approved_by = $2, approved_at = now(), revision = revision + 1 WHERE id = $1 RETURNING *`
              : `UPDATE billing.tax_registrations SET status = 'RETIRED', valid_to = $2, revision = revision + 1 WHERE id = $1 RETURNING *`,
            to === 'APPROVED' ? [id, actorId] : [id, validTo],
          );
          updated = r.rows[0] as RegistrationRow;
        } catch (error) {
          if (pgCode(error) === '23P01') {
            throw new ApiError('VALIDATION_FAILED', {
              fields: [
                {
                  path: 'body',
                  code: 'overlap',
                  message: 'Another approved registration with this GSTIN covers these dates',
                },
              ],
            });
          }
          throw error;
        }
        await audit(c, {
          actorId,
          action:
            to === 'APPROVED' ? 'settings.registration_approved' : 'settings.registration_retired',
          entityType: 'tax_registration',
          entityId: id,
          requestId,
          summary: {
            key: row.registration_key,
            taxId: maskTaxId(row.tax_id),
            validTo: validTo ?? null,
          },
        });
        return toRegistration(updated);
      });
    },

    async bankAccounts(): Promise<z.input<typeof BankAccount>[]> {
      const r = await pool.query<BankRow>(
        `SELECT ${BANK_COLS} FROM billing.bank_accounts ORDER BY active DESC, label, id`,
      );
      return r.rows.map(toBank);
    },

    async createBankAccount(
      input: z.output<typeof BankAccountInput>,
      actorId: string,
      requestId: string,
    ) {
      if (cipher === undefined)
        throw new ApiError('UNAVAILABLE', {
          message: 'Bank account encryption is not configured.',
        });
      const masked = maskAccountNumber(input.accountNumber);
      return withTransaction(pool, async (c) => {
        const enabled = await c.query(
          `SELECT 1 FROM billing.currencies WHERE code = $1 AND enabled`,
          [input.currency],
        );
        if (enabled.rowCount === 0) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body.currency',
                code: 'currency_disabled',
                message: 'Choose an enabled currency',
              },
            ],
          });
        }
        const r = await c.query<BankRow>(
          `INSERT INTO billing.bank_accounts (label, holder, bank_name, account_ciphertext, masked_account, ifsc, swift, currency)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${BANK_COLS}`,
          [
            input.label,
            input.holder,
            input.bankName,
            cipher.encrypt(input.accountNumber),
            masked,
            input.ifsc ?? null,
            input.swift ?? null,
            input.currency,
          ],
        );
        const row = r.rows[0] as BankRow;
        await audit(c, {
          actorId,
          action: 'settings.bank_account_added',
          entityType: 'bank_account',
          entityId: row.id,
          requestId,
          summary: { label: row.label, account: masked },
        });
        return toBank(row);
      });
    },

    async setBankAccountActive(
      id: string,
      active: boolean,
      expectedRevision: number,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const cur = await c.query<{ revision: number }>(
          `SELECT revision FROM billing.bank_accounts WHERE id = $1 FOR UPDATE`,
          [id],
        );
        if (cur.rows[0] === undefined) throw new ApiError('NOT_FOUND');
        assertRevision(cur.rows[0].revision, expectedRevision);
        const r = await c.query<BankRow>(
          `UPDATE billing.bank_accounts SET active = $2, revision = revision + 1, updated_at = now() WHERE id = $1 RETURNING ${BANK_COLS}`,
          [id, active],
        );
        const row = r.rows[0] as BankRow;
        await audit(c, {
          actorId,
          action: active ? 'settings.bank_account_activated' : 'settings.bank_account_deactivated',
          entityType: 'bank_account',
          entityId: id,
          requestId,
          summary: { account: row.masked_account },
        });
        return toBank(row);
      });
    },

    async sequences(): Promise<z.input<typeof Sequence>[]> {
      const r = await pool.query<SequenceRow>(
        `${SEQUENCE_SELECT} ORDER BY s.financial_year DESC, r.label, s.document_type`,
      );
      return r.rows.map(toSequence);
    },

    async createSequence(
      input: z.output<typeof SequenceInput>,
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const reg = await c.query<{ status: string }>(
          `SELECT status FROM billing.tax_registrations WHERE id = $1`,
          [input.registrationId],
        );
        if (reg.rows[0] === undefined) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              { path: 'body.registrationId', code: 'not_found', message: 'Choose a registration' },
            ],
          });
        }
        if (reg.rows[0].status === 'RETIRED') {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body.registrationId',
                code: 'retired',
                message: 'This registration is retired',
              },
            ],
          });
        }
        let id: string;
        try {
          const r = await c.query<{ id: string }>(
            `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, next_value, padding)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [
              input.registrationId,
              input.documentType,
              input.financialYear,
              input.prefix,
              input.nextValue ?? 1,
              input.padding,
            ],
          );
          id = r.rows[0]?.id as string;
        } catch (error) {
          if (pgCode(error) === '23505') {
            throw new ApiError('VALIDATION_FAILED', {
              fields: [
                {
                  path: 'body',
                  code: 'duplicate',
                  message:
                    'A sequence for this registration, document type and year already exists',
                },
              ],
            });
          }
          throw error;
        }
        const row = (await c.query<SequenceRow>(`${SEQUENCE_SELECT} WHERE s.id = $1`, [id]))
          .rows[0] as SequenceRow;
        await audit(c, {
          actorId,
          action: 'settings.sequence_created',
          entityType: 'invoice_sequence',
          entityId: id,
          requestId,
          summary: {
            documentType: row.document_type,
            financialYear: row.financial_year,
            nextNumber: toSequence(row).nextNumber,
          },
        });
        return toSequence(row);
      });
    },

    async updateSequence(
      id: string,
      input: {
        prefix?: string | undefined;
        padding?: number | undefined;
        nextValue?: number | undefined;
        expectedRevision: number;
      },
      actorId: string,
      requestId: string,
    ) {
      return withTransaction(pool, async (c) => {
        const cur = await c.query<SequenceRow>(
          `${SEQUENCE_SELECT} WHERE s.id = $1 FOR UPDATE OF s`,
          [id],
        );
        const row = cur.rows[0];
        if (row === undefined) throw new ApiError('NOT_FOUND');
        assertRevision(row.revision, input.expectedRevision);
        const prefix = input.prefix ?? row.prefix;
        const padding = input.padding ?? row.padding;
        const nextValue = input.nextValue ?? Number(row.next_value);
        if (nextValue < Number(row.next_value)) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body.nextValue',
                code: 'no_reuse',
                message: `The next number can only move forward (currently ${row.next_value})`,
              },
            ],
          });
        }
        const problem = documentNumberProblem(
          prefix,
          Math.max(nextValue, 10 ** (padding - 1)),
          padding,
        );
        if (problem !== null)
          throw new ApiError('VALIDATION_FAILED', {
            fields: [{ path: 'body.prefix', code: 'format', message: problem }],
          });
        await c.query(
          `UPDATE billing.invoice_sequences SET prefix = $2, padding = $3, next_value = $4, revision = revision + 1 WHERE id = $1`,
          [id, prefix, padding, nextValue],
        );
        const updated = (await c.query<SequenceRow>(`${SEQUENCE_SELECT} WHERE s.id = $1`, [id]))
          .rows[0] as SequenceRow;
        await audit(c, {
          actorId,
          action: 'settings.sequence_updated',
          entityType: 'invoice_sequence',
          entityId: id,
          requestId,
          summary: { from: toSequence(row).nextNumber, to: toSequence(updated).nextNumber },
        });
        return toSequence(updated);
      });
    },

    /**
     * Issuance readiness (IMP-08 "pending legal config blocks issue"): what must exist
     * before an invoice may be issued. IMP-17 refuses issuance while any blocker remains.
     */
    async readiness(now: Date = new Date()): Promise<z.input<typeof Readiness>> {
      const blockers: z.input<typeof Readiness>['blockers'] = [];
      await ensureSettings(pool);
      const company = await pool.query<{ current_version_id: string | null; timezone: string }>(
        `SELECT current_version_id, timezone FROM billing.company_settings`,
      );
      if ((company.rows[0]?.current_version_id ?? null) === null) {
        blockers.push({
          code: 'company_not_published',
          message: 'Publish the company details (legal name and registered address).',
          fixAt: '/settings/company',
        });
      }
      // Business dates follow the company's timezone (Asia/Kolkata by default), not UTC.
      const today = localDate(now, company.rows[0]?.timezone ?? 'Asia/Kolkata');
      const regs = await pool.query<{ id: string; label: string }>(
        `SELECT id, label FROM billing.tax_registrations
          WHERE status = 'APPROVED' AND valid_from <= $1 AND (valid_to IS NULL OR valid_to >= $1)`,
        [today],
      );
      if (regs.rowCount === 0) {
        blockers.push({
          code: 'no_approved_registration',
          message: 'Approve a tax registration that is valid today.',
          fixAt: '/settings/tax',
        });
      }
      const fy = financialYearOf(today);
      for (const reg of regs.rows) {
        const seq = await pool.query(
          `SELECT 1 FROM billing.invoice_sequences WHERE registration_id = $1 AND document_type = 'INVOICE' AND financial_year = $2`,
          [reg.id, fy],
        );
        if (seq.rowCount === 0) {
          blockers.push({
            code: 'no_invoice_sequence',
            message: `Create an invoice number sequence for ${reg.label}, financial year ${fy}.`,
            fixAt: '/settings/numbering',
          });
        }
      }
      return { ready: blockers.length === 0, blockers };
    },
  };
}

export type SettingsRepository = ReturnType<typeof createSettingsRepository>;
