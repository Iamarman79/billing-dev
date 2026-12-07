import {
  type CalcLine,
  CalculationError,
  calculate,
  parseDecimal,
  toFixed,
} from '@billing/billing-engine';
import {
  type ExportAuthorizationFacts,
  type InvoiceMode,
  OUTSIDE_INDIA,
  type ProfileFacts,
  type RateFacts,
  type RegistrationFacts,
  STRICT_TAX_POLICY,
  type TaxPolicy,
  resolveTaxContext,
} from '@billing/tax-engine';
import {
  type InvoiceDraft,
  type InvoiceDraftInput,
  type InvoiceOptions,
  type InvoicePreview,
  type InvoiceSummary,
  type SubmitCheck,
  isGstStateCode,
} from '@billing/validation';
import type pg from 'pg';
import type { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { type Db, assertRevision, audit, iso, pgCode, withTransaction } from '../lib/db.js';
import { localDate } from '../settings/repository.js';

/**
 * Invoice drafts (IMP-14; SRS-005 §05 SR-04.1–3; BSD-006 §09–10). A save replaces the
 * whole draft under an optimistic revision. Incomplete drafts are stored; what still
 * blocks submission is returned as `issues`. Totals always come from the billing engine
 * (IMP-12) and the tax context from the tax engine (IMP-13), never from the client.
 */
type Draft = z.output<typeof InvoiceDraftInput>;
type Issue = { path: string; code: string; message: string };

interface ServiceRow {
  id: string;
  name: string;
  description: string;
  sac_hsn: string | null;
  unit: string;
  default_price: string;
  currency: string;
  archived: boolean;
  tax_profile_id: string | null;
}
interface ClientRow {
  id: string;
  name: string;
  country: string;
  archived: boolean;
  default_currency: string;
  default_terms_days: number;
  billing_state: string | null;
}

/** Everything the draft refers to, loaded once per save/read. */
interface Context {
  baseCurrency: string;
  policy: TaxPolicy;
  companyVersionId: string | null;
  currency: { code: string; minorUnits: number; enabled: boolean } | null;
  client: ClientRow | null;
  registration: RegistrationFacts | null;
  services: Map<string, ServiceRow>;
  profiles: Map<string, ProfileFacts>;
  rates: Map<string, RateFacts>;
  exportAuthorization: ExportAuthorizationFacts | null;
  bankAccount: { id: string; active: boolean } | null;
}

/** "10000.000000" → "10000"; "0.500000" → "0.5" (echoing what the person typed). */
export function trimDecimal(value: string): string {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

const DATE = (col: string) => `${col}::text AS ${col.split('.').pop() ?? col}`;

export function createInvoiceRepository(pool: pg.Pool) {
  async function loadContext(c: Db, d: Draft): Promise<Context> {
    const settings = await c.query<{
      base_currency: string;
      current_version_id: string | null;
      international_policy: Partial<TaxPolicy> | null;
    }>(
      'SELECT base_currency, current_version_id, international_policy FROM billing.company_settings',
    );
    const ctx: Context = {
      baseCurrency: settings.rows[0]?.base_currency ?? 'INR',
      policy: { ...STRICT_TAX_POLICY, ...(settings.rows[0]?.international_policy ?? {}) },
      companyVersionId: settings.rows[0]?.current_version_id ?? null,
      currency: null,
      client: null,
      registration: null,
      services: new Map(),
      profiles: new Map(),
      rates: new Map(),
      exportAuthorization: null,
      bankAccount: null,
    };
    if (d.currency !== undefined) {
      const r = await c.query<{ code: string; minor_units: number; enabled: boolean }>(
        'SELECT code, minor_units, enabled FROM billing.currencies WHERE code = $1',
        [d.currency],
      );
      const row = r.rows[0];
      if (row !== undefined)
        ctx.currency = { code: row.code, minorUnits: row.minor_units, enabled: row.enabled };
    }
    if (d.clientId !== undefined) {
      const r = await c.query<ClientRow>(
        `SELECT c.id, c.name, c.country, c.archived_at IS NOT NULL AS archived, c.default_currency,
                c.default_terms_days,
                (SELECT a.state_code FROM billing.client_addresses a
                  WHERE a.client_id = c.id AND a.kind = 'BILLING' AND a.is_default AND a.archived_at IS NULL) AS billing_state
           FROM billing.clients c WHERE c.id = $1`,
        [d.clientId],
      );
      ctx.client = r.rows[0] ?? null;
    }
    if (d.registrationId !== undefined) {
      const r = await c.query<{
        id: string;
        status: RegistrationFacts['status'];
        jurisdiction: RegistrationFacts['jurisdiction'];
        state_code: string | null;
        valid_from: string;
        valid_to: string | null;
      }>(
        `SELECT id, status, jurisdiction, state_code, ${DATE('valid_from')}, ${DATE('valid_to')}
           FROM billing.tax_registrations WHERE id = $1`,
        [d.registrationId],
      );
      const row = r.rows[0];
      if (row !== undefined)
        ctx.registration = {
          id: row.id,
          status: row.status,
          jurisdiction: row.jurisdiction,
          stateCode: row.state_code,
          validFrom: row.valid_from,
          validTo: row.valid_to,
        };
    }
    const serviceIds = [
      ...new Set(d.lines.flatMap((l) => (l.serviceId === undefined ? [] : [l.serviceId]))),
    ];
    if (serviceIds.length > 0) {
      const r = await c.query<ServiceRow>(
        `SELECT id, name, description, sac_hsn, unit, default_price::text AS default_price, currency,
                archived_at IS NOT NULL AS archived, tax_profile_id
           FROM billing.services WHERE id = ANY ($1::uuid[])`,
        [serviceIds],
      );
      for (const row of r.rows) ctx.services.set(row.id, row);
    }
    // Profiles named by lines, plus the defaults of their services.
    const profileIds = [
      ...new Set(
        d.lines.flatMap((l) => {
          const fromService =
            l.serviceId === undefined ? null : ctx.services.get(l.serviceId)?.tax_profile_id;
          return [l.taxProfileId, fromService].filter((x): x is string => typeof x === 'string');
        }),
      ),
    ];
    if (profileIds.length > 0) {
      const r = await c.query<{
        id: string;
        profile_key: string;
        version: number;
        status: ProfileFacts['status'];
        jurisdiction: ProfileFacts['jurisdiction'];
        treatment: string;
        document_type: string;
        effective_from: string;
        effective_to: string | null;
        components: { id: string; code: string; rate: string }[] | null;
      }>(
        `SELECT p.id, p.profile_key, p.version, p.status, p.jurisdiction, p.treatment, p.document_type,
                ${DATE('p.effective_from')}, ${DATE('p.effective_to')},
                (SELECT json_agg(json_build_object('id', t.id, 'code', t.code, 'rate', t.rate::text) ORDER BY t.ordinal)
                   FROM billing.tax_profile_components t WHERE t.profile_id = p.id) AS components
           FROM billing.tax_profiles p WHERE p.id = ANY ($1::uuid[])`,
        [profileIds],
      );
      for (const row of r.rows)
        ctx.profiles.set(row.id, {
          id: row.id,
          profileKey: row.profile_key,
          version: row.version,
          status: row.status,
          jurisdiction: row.jurisdiction,
          treatment: row.treatment,
          documentType: row.document_type,
          effectiveFrom: row.effective_from,
          effectiveTo: row.effective_to,
          components: (row.components ?? []).map((x) => ({ ...x, rate: trimDecimal(x.rate) })),
        });
    }
    const rateIds = [d.reportingRateId, d.statutoryRateId].filter(
      (x): x is string => x !== undefined,
    );
    if (rateIds.length > 0) {
      const r = await c.query<{
        id: string;
        from_currency: string;
        to_currency: string;
        rate: string;
        rate_date: string;
        purpose: RateFacts['purpose'];
      }>(
        `SELECT id, from_currency, to_currency, rate::text AS rate, ${DATE('rate_date')}, purpose
           FROM billing.exchange_rates WHERE id = ANY ($1::uuid[])`,
        [rateIds],
      );
      for (const row of r.rows)
        ctx.rates.set(row.id, {
          id: row.id,
          fromCurrency: row.from_currency,
          toCurrency: row.to_currency,
          rate: trimDecimal(row.rate),
          rateDate: row.rate_date,
          purpose: row.purpose,
        });
    }
    if (d.exportAuthorizationId !== undefined) {
      const r = await c.query<{
        id: string;
        registration_id: string;
        kind: ExportAuthorizationFacts['kind'];
        status: ExportAuthorizationFacts['status'];
        valid_from: string;
        valid_to: string;
      }>(
        `SELECT id, registration_id, kind, status, ${DATE('valid_from')}, ${DATE('valid_to')}
           FROM billing.export_authorizations WHERE id = $1`,
        [d.exportAuthorizationId],
      );
      const row = r.rows[0];
      if (row !== undefined)
        ctx.exportAuthorization = {
          id: row.id,
          registrationId: row.registration_id,
          kind: row.kind,
          status: row.status,
          validFrom: row.valid_from,
          validTo: row.valid_to,
        };
    }
    if (d.bankAccountId !== undefined) {
      const r = await c.query<{ id: string; active: boolean }>(
        'SELECT id, active FROM billing.bank_accounts WHERE id = $1',
        [d.bankAccountId],
      );
      ctx.bankAccount = r.rows[0] ?? null;
    }
    return ctx;
  }

  async function todayInCompanyZone(c: Db): Promise<string> {
    const r = await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings');
    return localDate(new Date(), r.rows[0]?.timezone ?? 'Asia/Kolkata');
  }

  /**
   * Fills empty fields from the client and services (SR-04: "client defaults copied").
   * Only applied when the client/service is newly chosen, never over what was entered.
   */
  async function withDefaults(
    c: Db,
    d: Draft,
    previous: { clientId: string | null; lineServices: Map<string, string | null> } | null,
  ): Promise<Draft> {
    let next: Draft = { ...d, lines: [...d.lines] };
    if (previous === null && next.issueDate === undefined)
      next = { ...next, issueDate: await todayInCompanyZone(c) };
    if (previous === null && next.registrationId === undefined) {
      const today = next.issueDate ?? (await todayInCompanyZone(c));
      const r = await c.query<{ id: string }>(
        `SELECT id FROM billing.tax_registrations
          WHERE status = 'APPROVED' AND valid_from <= $1 AND (valid_to IS NULL OR valid_to >= $1)`,
        [today],
      );
      const only = r.rowCount === 1 ? r.rows[0]?.id : undefined;
      if (only !== undefined) next = { ...next, registrationId: only };
    }
    const ctx = await loadContext(c, next);
    const client = ctx.client;
    if (client !== null && !client.archived && client.id !== previous?.clientId) {
      next = {
        ...next,
        ...(next.currency === undefined ? { currency: client.default_currency } : {}),
        ...(next.dueDate === undefined && next.issueDate !== undefined
          ? { dueDate: addDays(next.issueDate, client.default_terms_days) }
          : {}),
      };
      if (next.placeOfSupply === undefined) {
        const pos =
          client.country === 'IN'
            ? client.billing_state !== null && isGstStateCode(client.billing_state)
              ? client.billing_state
              : undefined
            : OUTSIDE_INDIA;
        if (pos !== undefined) next = { ...next, placeOfSupply: pos };
      }
      if (next.mode === undefined) {
        const mode: InvoiceMode =
          client.country !== 'IN'
            ? 'INTERNATIONAL'
            : ctx.registration?.jurisdiction === 'UNREGISTERED'
              ? 'NON_GST'
              : 'GST';
        next = { ...next, mode };
      }
    }
    next = {
      ...next,
      lines: next.lines.map((line) => {
        if (line.serviceId === undefined) return line;
        const before = line.id === undefined ? undefined : previous?.lineServices.get(line.id);
        if (before === line.serviceId) return line; // service unchanged: keep the line as entered
        const s = ctx.services.get(line.serviceId);
        if (s === undefined || s.archived) return line;
        return {
          ...line,
          description: line.description ?? (s.description === '' ? s.name : s.description),
          ...(line.sacHsn === undefined && s.sac_hsn !== null ? { sacHsn: s.sac_hsn } : {}),
          unit: line.unit ?? s.unit,
          quantity: line.quantity ?? '1',
          unitPrice: line.unitPrice ?? trimDecimal(s.default_price),
          ...(line.taxProfileId === undefined && s.tax_profile_id !== null
            ? { taxProfileId: s.tax_profile_id }
            : {}),
        };
      }),
    };
    return next;
  }

  /** References that must exist (and be usable) before anything is stored. */
  function referenceIssues(d: Draft, ctx: Context, stored: StoredRefs | null): Issue[] {
    const issues: Issue[] = [];
    const add = (path: string, code: string, message: string) =>
      issues.push({ path, code, message });
    if (d.currency !== undefined && (ctx.currency === null || !ctx.currency.enabled))
      add('currency', 'not_enabled', 'This currency is not enabled');
    if (d.clientId !== undefined) {
      if (ctx.client === null) add('clientId', 'not_found', 'This client does not exist');
      else if (ctx.client.archived && stored?.clientId !== d.clientId)
        add('clientId', 'archived', 'Archived clients cannot be used on a new invoice');
    }
    if (d.registrationId !== undefined && ctx.registration === null)
      add('registrationId', 'not_found', 'This registration does not exist');
    for (const [id, path] of [
      [d.reportingRateId, 'reportingRateId'],
      [d.statutoryRateId, 'statutoryRateId'],
    ] as const)
      if (id !== undefined && !ctx.rates.has(id))
        add(path, 'not_found', 'This exchange rate does not exist');
    if (d.exportAuthorizationId !== undefined && ctx.exportAuthorization === null)
      add('exportAuthorizationId', 'not_found', 'This LUT/bond does not exist');
    if (d.bankAccountId !== undefined && (ctx.bankAccount === null || !ctx.bankAccount.active))
      add('bankAccountId', 'not_available', 'Choose a bank account that is in use');
    d.lines.forEach((l, i) => {
      const p = `lines.${String(i)}`;
      if (l.serviceId !== undefined) {
        const s = ctx.services.get(l.serviceId);
        if (s === undefined) add(`${p}.serviceId`, 'not_found', 'This service does not exist');
        else if (s.archived && stored?.lineServices.get(l.id ?? '') !== l.serviceId)
          add(`${p}.serviceId`, 'archived', 'Archived services cannot be added to an invoice');
      }
      if (l.taxProfileId !== undefined) {
        const prof = ctx.profiles.get(l.taxProfileId);
        if (prof === undefined)
          add(`${p}.taxProfileId`, 'not_found', 'This tax rule does not exist');
        else if (
          prof.status !== 'APPROVED' &&
          stored?.lineProfiles.get(l.id ?? '') !== l.taxProfileId
        )
          add(`${p}.taxProfileId`, 'not_approved', 'Only approved tax rules can be used');
      }
    });
    return issues;
  }

  /** Calculation + tax context + completeness. Pure given the context. */
  function evaluate(d: Draft, ctx: Context) {
    const issues: Issue[] = [];
    const add = (path: string, code: string, message: string) =>
      issues.push({ path, code, message });

    if (ctx.companyVersionId === null)
      add('company', 'not_published', 'Publish the company details in Settings first');
    if (d.clientId === undefined) add('clientId', 'required', 'Choose a client');
    else if (ctx.client?.archived === true) add('clientId', 'archived', 'This client is archived');
    if (d.dueDate === undefined) add('dueDate', 'required', 'Enter the due date');
    if (d.currency === undefined) add('currency', 'required', 'Choose the currency');
    if (d.lines.length === 0) add('lines', 'required', 'Add at least one line');
    d.lines.forEach((l, i) => {
      const p = `lines.${String(i)}`;
      if (l.description === undefined || l.description === '')
        add(`${p}.description`, 'required', 'Describe this line');
      if (l.quantity === undefined) add(`${p}.quantity`, 'required', 'Enter the quantity');
      if (l.unitPrice === undefined) add(`${p}.unitPrice`, 'required', 'Enter the price');
      if (l.serviceId !== undefined && ctx.services.get(l.serviceId)?.archived === true)
        add(`${p}.serviceId`, 'archived', 'This service is archived');
    });

    // Authoritative calculation, whenever the numbers are all there.
    let calc: ReturnType<typeof calculate> | null = null;
    const cur = ctx.currency;
    if (
      cur !== null &&
      d.lines.every((l) => l.quantity !== undefined && l.unitPrice !== undefined)
    ) {
      const lines: CalcLine[] = d.lines.map((l, i) => {
        const prof = l.taxProfileId === undefined ? undefined : ctx.profiles.get(l.taxProfileId);
        const service = l.serviceId === undefined ? undefined : ctx.services.get(l.serviceId);
        return {
          id: l.id ?? `new-${String(i).padStart(4, '0')}`,
          quantity: l.quantity ?? '0',
          unitPrice: l.unitPrice ?? '0',
          ...(service === undefined ? {} : { currency: service.currency }),
          discount: l.discount ?? null,
          components: (prof?.components ?? []).map((x) => ({
            code: x.code,
            rate: x.rate,
            ref: x.id,
          })),
        };
      });
      try {
        calc = calculate({
          currency: { code: cur.code, minorUnits: cur.minorUnits },
          lines,
          documentDiscount: d.documentDiscount ?? null,
        });
      } catch (error) {
        if (!(error instanceof CalculationError)) throw error;
        for (const i of error.issues)
          issues.push({
            ...i,
            path: i.path.replace(/^(lines\.\d+)\.components\.\d+\.\w+$/, '$1.taxProfileId'),
          });
      }
    }

    const tax = resolveTaxContext({
      policy: ctx.policy,
      taxDate: d.issueDate ?? null,
      mode: d.mode ?? null,
      currency: d.currency ?? null,
      baseCurrency: ctx.baseCurrency,
      registration: ctx.registration,
      placeOfSupply: d.placeOfSupply ?? null,
      recipientCountry: ctx.client?.country ?? null,
      reverseCharge: d.reverseCharge ?? null,
      exportAuthorization: ctx.exportAuthorization,
      declaration: d.declaration ?? null,
      exportEligibility: d.exportEligibility ?? null,
      reportingRate:
        d.reportingRateId === undefined ? null : (ctx.rates.get(d.reportingRateId) ?? null),
      statutoryRate:
        d.statutoryRateId === undefined ? null : (ctx.rates.get(d.statutoryRateId) ?? null),
      lines: d.lines.map((l) => ({
        profile: l.taxProfileId === undefined ? null : (ctx.profiles.get(l.taxProfileId) ?? null),
      })),
    });
    const seen = new Set<string>();
    const all = [...issues, ...tax.issues].filter((i) => {
      const key = `${i.path}|${i.code}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { calc, issues: all, documentType: tax.documentType, supplyType: tax.supplyType };
  }

  // ---------------------------------------------------------------- persistence
  interface StoredRefs {
    clientId: string | null;
    lineServices: Map<string, string | null>;
    lineProfiles: Map<string, string | null>;
  }

  async function storedRefs(c: Db, invoiceId: string): Promise<StoredRefs> {
    const h = await c.query<{ client_id: string | null }>(
      'SELECT client_id FROM billing.invoices WHERE id = $1',
      [invoiceId],
    );
    const l = await c.query<{
      id: string;
      service_id: string | null;
      tax_profile_id: string | null;
    }>('SELECT id, service_id, tax_profile_id FROM billing.invoice_items WHERE invoice_id = $1', [
      invoiceId,
    ]);
    return {
      clientId: h.rows[0]?.client_id ?? null,
      lineServices: new Map(l.rows.map((r) => [r.id, r.service_id])),
      lineProfiles: new Map(l.rows.map((r) => [r.id, r.tax_profile_id])),
    };
  }

  async function writeDraft(
    c: pg.PoolClient,
    invoiceId: string,
    d: Draft,
    ctx: Context,
  ): Promise<void> {
    const ev = evaluate(d, ctx);
    await c.query(
      `UPDATE billing.invoices SET
          client_id = $2, registration_id = $3, company_version_id = $4, mode = $5, currency = $6,
          issue_date = $7, due_date = $8, place_of_supply = $9, reverse_charge = $10, reference = $11,
          notes = $12, document_discount_kind = $13, document_discount = $14, bank_account_id = $15,
          export_authorization_id = $16, reporting_rate_id = $17, statutory_rate_id = $18,
          export_eligibility = $19, declaration = $20, treatment = $21, document_type = $22
        WHERE id = $1`,
      [
        invoiceId,
        d.clientId ?? null,
        d.registrationId ?? null,
        ctx.companyVersionId,
        d.mode ?? null,
        d.currency ?? null,
        d.issueDate ?? null,
        d.dueDate ?? null,
        d.placeOfSupply ?? null,
        d.reverseCharge ?? null,
        d.reference ?? null,
        d.notes ?? null,
        d.documentDiscount?.kind ?? null,
        d.documentDiscount?.value ?? null,
        d.bankAccountId ?? null,
        d.exportAuthorizationId ?? null,
        d.reportingRateId ?? null,
        d.statutoryRateId ?? null,
        d.exportEligibility === undefined ? null : JSON.stringify(d.exportEligibility),
        d.declaration ?? null,
        ev.supplyType,
        ev.documentType,
      ],
    );

    // Lines: keep ids, delete removed lines, reorder under a deferred unique key.
    await c.query('SET CONSTRAINTS billing.invoice_items_position_uk DEFERRED');
    await c.query(
      `DELETE FROM billing.invoice_taxes WHERE invoice_item_id IN (SELECT id FROM billing.invoice_items WHERE invoice_id = $1)`,
      [invoiceId],
    );
    const existing = new Set(
      (
        await c.query<{ id: string }>(
          'SELECT id FROM billing.invoice_items WHERE invoice_id = $1',
          [invoiceId],
        )
      ).rows.map((r) => r.id),
    );
    const keep = new Set(d.lines.flatMap((l) => (l.id === undefined ? [] : [l.id])));
    const removed = [...existing].filter((id) => !keep.has(id));
    if (removed.length > 0)
      await c.query('DELETE FROM billing.invoice_items WHERE id = ANY ($1::uuid[])', [removed]);

    const toDb = (x: string | undefined) => (x === undefined ? null : x);
    for (const [i, line] of d.lines.entries()) {
      const result = ev.calc?.lines[i];
      const values = [
        line.serviceId ?? null,
        line.description ?? null,
        line.sacHsn ?? null,
        line.unit ?? null,
        line.quantity ?? null,
        line.unitPrice ?? null,
        line.discount?.kind ?? null,
        line.discount?.value ?? null,
        line.taxProfileId ?? null,
        toDb(result?.gross),
        toDb(result?.lineDiscount),
        toDb(result?.allocatedDiscount),
        toDb(result?.taxable),
        toDb(result?.taxTotal),
        toDb(result?.lineTotal),
      ];
      let itemId: string;
      if (line.id !== undefined && existing.has(line.id)) {
        await c.query(
          `UPDATE billing.invoice_items SET position = $2, service_id = $3, description = $4, sac_hsn = $5,
                  unit = $6, quantity = $7, unit_price = $8, discount_kind = $9, discount_input = $10,
                  tax_profile_id = $11, gross = $12, line_discount = $13, allocated_discount = $14,
                  taxable = $15, tax_total = $16, line_total = $17
            WHERE id = $1`,
          [line.id, i + 1, ...values],
        );
        itemId = line.id;
      } else {
        try {
          const r = await c.query<{ id: string }>(
            `INSERT INTO billing.invoice_items (id, invoice_id, position, service_id, description, sac_hsn, unit,
                    quantity, unit_price, discount_kind, discount_input, tax_profile_id, gross, line_discount,
                    allocated_discount, taxable, tax_total, line_total)
             VALUES (coalesce($1, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
             RETURNING id`,
            [line.id ?? null, invoiceId, i + 1, ...values],
          );
          itemId = r.rows[0]?.id ?? '';
        } catch (error) {
          if (pgCode(error) === '23505')
            throw fieldError(`lines.${String(i)}.id`, 'taken', 'This line id is already in use');
          throw error;
        }
      }
      for (const [k, comp] of (result?.components ?? []).entries()) {
        await c.query(
          `INSERT INTO billing.invoice_taxes (invoice_item_id, profile_component_id, code, rate, taxable_base, amount, ordinal)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [itemId, comp.ref, comp.code, comp.rate, comp.taxableBase, comp.amount, k + 1],
        );
      }
    }
  }

  // ---------------------------------------------------------------- reading
  interface HeaderRow {
    id: string;
    state: z.output<typeof InvoiceDraft>['state'];
    revision: number;
    client_id: string | null;
    client_name: string | null;
    client_archived: boolean | null;
    registration_id: string | null;
    company_version_id: string | null;
    mode: InvoiceMode | null;
    currency: string | null;
    issue_date: string | null;
    due_date: string | null;
    place_of_supply: string | null;
    reverse_charge: boolean | null;
    reference: string | null;
    notes: string | null;
    document_discount_kind: 'PERCENT' | 'AMOUNT' | null;
    document_discount: string | null;
    bank_account_id: string | null;
    export_authorization_id: string | null;
    reporting_rate_id: string | null;
    statutory_rate_id: string | null;
    export_eligibility: Record<string, string | boolean> | null;
    declaration: string | null;
    created_by: string;
    created_at: Date;
    updated_at: Date;
  }
  interface LineRow {
    id: string;
    position: number;
    service_id: string | null;
    description: string | null;
    sac_hsn: string | null;
    unit: string | null;
    quantity: string | null;
    unit_price: string | null;
    discount_kind: 'PERCENT' | 'AMOUNT' | null;
    discount_input: string | null;
    tax_profile_id: string | null;
  }

  async function readStored(
    c: Db,
    id: string,
  ): Promise<{ header: HeaderRow; lines: LineRow[] } | null> {
    const h = await c.query<HeaderRow>(
      `SELECT i.id, i.state, i.revision, i.client_id, c.name AS client_name, c.archived_at IS NOT NULL AS client_archived,
              i.registration_id, i.company_version_id, i.mode, i.currency, ${DATE('i.issue_date')}, ${DATE('i.due_date')},
              i.place_of_supply, i.reverse_charge, i.reference, i.notes, i.document_discount_kind,
              i.document_discount::text AS document_discount, i.bank_account_id, i.export_authorization_id,
              i.reporting_rate_id, i.statutory_rate_id, i.export_eligibility, i.declaration, i.created_by,
              i.created_at, i.updated_at
         FROM billing.invoices i LEFT JOIN billing.clients c ON c.id = i.client_id WHERE i.id = $1`,
      [id],
    );
    const header = h.rows[0];
    if (header === undefined) return null;
    const l = await c.query<LineRow>(
      `SELECT id, position, service_id, description, sac_hsn, unit, quantity::text AS quantity,
              unit_price::text AS unit_price, discount_kind, discount_input::text AS discount_input, tax_profile_id
         FROM billing.invoice_items WHERE invoice_id = $1 ORDER BY position`,
      [id],
    );
    return { header, lines: l.rows };
  }

  function toDraft(header: HeaderRow, lines: LineRow[]): Draft {
    const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);
    const draft: Record<string, unknown> = {
      clientId: opt(header.client_id),
      registrationId: opt(header.registration_id),
      mode: opt(header.mode),
      currency: opt(header.currency),
      issueDate: opt(header.issue_date),
      dueDate: opt(header.due_date),
      placeOfSupply: opt(header.place_of_supply),
      reverseCharge: opt(header.reverse_charge),
      reference: opt(header.reference),
      notes: opt(header.notes),
      documentDiscount:
        header.document_discount_kind === null || header.document_discount === null
          ? undefined
          : { kind: header.document_discount_kind, value: trimDecimal(header.document_discount) },
      bankAccountId: opt(header.bank_account_id),
      exportAuthorizationId: opt(header.export_authorization_id),
      reportingRateId: opt(header.reporting_rate_id),
      statutoryRateId: opt(header.statutory_rate_id),
      exportEligibility: opt(header.export_eligibility),
      declaration: opt(header.declaration),
      lines: lines.map((l) => {
        const line: Record<string, unknown> = {
          id: l.id,
          serviceId: opt(l.service_id),
          description: opt(l.description),
          sacHsn: opt(l.sac_hsn),
          unit: opt(l.unit),
          quantity: l.quantity === null ? undefined : trimDecimal(l.quantity),
          unitPrice: l.unit_price === null ? undefined : trimDecimal(l.unit_price),
          discount:
            l.discount_kind === null || l.discount_input === null
              ? undefined
              : { kind: l.discount_kind, value: trimDecimal(l.discount_input) },
          taxProfileId: opt(l.tax_profile_id),
        };
        return Object.fromEntries(Object.entries(line).filter(([, v]) => v !== undefined));
      }),
    };
    return Object.fromEntries(Object.entries(draft).filter(([, v]) => v !== undefined)) as Draft;
  }

  function totalsOf(calc: NonNullable<ReturnType<typeof evaluate>['calc']>) {
    return { ...calc.totals, taxBreakdown: [...calc.taxBreakdown] };
  }

  async function getDraft(c: Db, id: string): Promise<z.input<typeof InvoiceDraft>> {
    const stored = await readStored(c, id);
    if (stored === null) throw new ApiError('NOT_FOUND');
    const { header, lines } = stored;
    const d = toDraft(header, lines);
    const ctx = await loadContext(c, d);
    const ev = evaluate(d, ctx);
    const life = await lifecycleOf(c, id, header.revision, ctx.currency?.minorUnits ?? 2);
    const frozen = header.state !== 'DRAFT';
    return {
      id: header.id,
      state: header.state,
      revision: header.revision,
      client:
        header.client_id === null
          ? null
          : {
              id: header.client_id,
              name: header.client_name ?? '',
              archived: header.client_archived === true,
            },
      registrationId: header.registration_id,
      companyVersionId: header.company_version_id,
      mode: header.mode,
      currency: header.currency,
      issueDate: header.issue_date,
      dueDate: header.due_date,
      placeOfSupply: header.place_of_supply,
      reverseCharge: header.reverse_charge,
      reference: header.reference,
      notes: header.notes,
      documentDiscount: d.documentDiscount ?? null,
      bankAccountId: header.bank_account_id,
      exportAuthorizationId: header.export_authorization_id,
      reportingRateId: header.reporting_rate_id,
      statutoryRateId: header.statutory_rate_id,
      exportEligibility: header.export_eligibility,
      declaration: header.declaration,
      createdBy: header.created_by,
      createdAt: iso(header.created_at) ?? '',
      updatedAt: iso(header.updated_at) ?? '',
      lines: lines.map((l, i) => {
        const r = ev.calc?.lines[i];
        const line = d.lines[i];
        return {
          id: l.id,
          position: l.position,
          serviceId: l.service_id,
          description: l.description,
          sacHsn: l.sac_hsn,
          unit: l.unit,
          quantity: line?.quantity ?? null,
          unitPrice: line?.unitPrice ?? null,
          discount: line?.discount ?? null,
          taxProfileId: l.tax_profile_id,
          gross: r?.gross ?? null,
          lineDiscount: r?.lineDiscount ?? null,
          allocatedDiscount: r?.allocatedDiscount ?? null,
          taxable: r?.taxable ?? null,
          taxTotal: r?.taxTotal ?? null,
          lineTotal: r?.lineTotal ?? null,
          taxes: (r?.components ?? []).map((x) => ({
            code: x.code,
            rate: x.rate,
            taxableBase: x.taxableBase,
            amount: x.amount,
          })),
        };
      }),
      // Issued invoices show their frozen snapshot, never a recalculation.
      totals: life.snapshotTotals ?? (ev.calc === null ? null : totalsOf(ev.calc)),
      calculation:
        life.snapshotCalc ??
        (ev.calc === null
          ? null
          : { version: ev.calc.calculationVersion, roundingPolicy: ev.calc.roundingPolicy }),
      documentType: ev.documentType,
      supplyType: ev.supplyType,
      // Submission blockers only matter while editing.
      issues: frozen ? [] : ev.issues,
      number: life.number,
      paid: life.paid,
      balance: life.balance,
      collection: life.collection,
      overdue: life.overdue,
      issuedAt: iso(life.issuedAt),
      cancelledAt: iso(life.cancelledAt),
      submittedBy: life.submittedBy,
      history: life.history,
      pdf: life.pdf,
      registration: life.registration,
    };
  }

  /** Number, approvals, history, snapshot totals, PDF and IRP state for one invoice. */
  async function lifecycleOf(c: Db, id: string, revision: number, minor: number) {
    const n = await c.query<{ number: string; issued_at: Date | null; cancelled_at: Date | null }>(
      `SELECT dn.number, i.issued_at, i.cancelled_at FROM billing.invoices i
         LEFT JOIN billing.document_numbers dn ON dn.invoice_id = i.id WHERE i.id = $1`,
      [id],
    );
    const sub = await c.query<{ id: string; name: string }>(
      `SELECT u.id, u.display_name AS name FROM billing.invoice_approvals a JOIN billing.users u ON u.id = a.actor_id
        WHERE a.invoice_id = $1 AND a.revision = $2 AND a.action = 'SUBMIT' ORDER BY a.created_at DESC LIMIT 1`,
      [id, revision],
    );
    const hist = await c.query<{
      created_at: Date;
      from_state: string | null;
      to_state: string;
      revision: number;
      actor: string | null;
      reason: string | null;
    }>(
      `SELECT e.created_at, e.from_state, e.to_state, e.revision, u.display_name AS actor, e.reason
         FROM billing.invoice_events e LEFT JOIN billing.users u ON u.id = e.actor_id
        WHERE e.invoice_id = $1 ORDER BY e.created_at, e.id`,
      [id],
    );
    const snap = await c.query<{
      gross: string;
      line_discount: string;
      document_discount: string;
      taxable: string;
      tax_total: string;
      rounding: string;
      total: string;
      calc_version: string;
      rounding_policy: string;
      payload: { taxBreakdown?: { code: string; rate: string; amount: string }[] };
    }>(
      `SELECT gross::text, line_discount::text, document_discount::text, taxable::text, tax_total::text,
              rounding::text, total::text, calc_version, rounding_policy, payload
         FROM billing.invoice_snapshots WHERE invoice_id = $1`,
      [id],
    );
    const pdf = await c.query<{
      id: string;
      generation: number;
      status: 'NOT_REQUESTED' | 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED';
    }>(
      `SELECT id, generation, status FROM billing.documents
        WHERE invoice_id = $1 AND kind = 'INVOICE_PDF' ORDER BY generation DESC LIMIT 1`,
      [id],
    );
    const reg = await c.query<{
      status: 'PENDING' | 'SUBMITTED' | 'REGISTERED' | 'REJECTED' | 'UNKNOWN' | 'CANCELLED';
      irn: string | null;
      acknowledgement_no: string | null;
    }>(
      'SELECT status, irn, acknowledgement_no FROM billing.invoice_registrations WHERE invoice_id = $1',
      [id],
    );
    const bal = await c.query<{ paid: string; balance: string; state: string; overdue: boolean }>(
      `SELECT b.paid::text, b.balance::text, b.state,
              (b.state = 'ISSUED' AND b.balance > 0 AND b.due_date < (now() AT TIME ZONE coalesce((SELECT timezone FROM billing.company_settings), 'Asia/Kolkata'))::date) AS overdue
         FROM billing.invoice_balances b WHERE b.invoice_id = $1`,
      [id],
    );
    const b0 = bal.rows[0];
    const s0 = snap.rows[0];
    const money = (x: string) => toFixed(parseDecimal(x, { allowNegative: true }), minor);
    const p0 = pdf.rows[0];
    const r0 = reg.rows[0];
    return {
      number: n.rows[0]?.number ?? null,
      paid: b0 === undefined ? null : money(b0.paid),
      balance: b0 === undefined ? null : money(b0.balance),
      collection: collectionOf(b0),
      overdue: b0?.overdue === true,
      issuedAt: n.rows[0]?.issued_at ?? null,
      cancelledAt: n.rows[0]?.cancelled_at ?? null,
      submittedBy: sub.rows[0] ?? null,
      history: hist.rows.map((h) => ({
        at: iso(h.created_at) ?? '',
        fromState: h.from_state as z.output<typeof InvoiceDraft>['state'] | null,
        toState: h.to_state as z.output<typeof InvoiceDraft>['state'],
        revision: h.revision,
        actor: h.actor,
        reason: h.reason,
      })),
      snapshotTotals:
        s0 === undefined
          ? null
          : {
              gross: money(s0.gross),
              lineDiscount: money(s0.line_discount),
              documentDiscount: money(s0.document_discount),
              taxable: money(s0.taxable),
              taxTotal: money(s0.tax_total),
              rounding: money(s0.rounding),
              total: money(s0.total),
              taxBreakdown: s0.payload.taxBreakdown ?? [],
            },
      snapshotCalc:
        s0 === undefined ? null : { version: s0.calc_version, roundingPolicy: s0.rounding_policy },
      pdf:
        p0 === undefined
          ? null
          : { documentId: p0.id, generation: p0.generation, status: p0.status },
      registration:
        r0 === undefined
          ? null
          : { status: r0.status, irn: r0.irn, acknowledgementNo: r0.acknowledgement_no },
    };
  }

  return {
    /** For the lifecycle commands (IMP-17): read and evaluate stored content in a transaction. */
    internals: { readStored, toDraft, loadContext, evaluate },
    get: (id: string) => getDraft(pool, id),

    /** Approved, currently usable choices for the editor (IMP-15). */
    async options(): Promise<z.input<typeof InvoiceOptions>> {
      const regs = await pool.query<{
        id: string;
        label: string;
        state_code: string | null;
        tax_id: string | null;
      }>(
        `SELECT id, label, state_code, tax_id FROM billing.tax_registrations
          WHERE status = 'APPROVED' AND (valid_to IS NULL OR valid_to >= current_date) ORDER BY label`,
      );
      const rules = await pool.query<{
        id: string;
        profile_key: string;
        version: number;
        jurisdiction: string;
        treatment: string;
        summary: string | null;
        effective_from: string;
        effective_to: string | null;
      }>(
        `SELECT p.id, p.profile_key, p.version, p.jurisdiction, p.treatment, p.effective_from::text, p.effective_to::text,
                (SELECT string_agg(t.code || ' ' || trim(trailing '.' from trim(trailing '0' from t.rate::text)) || '%', ' + ' ORDER BY t.ordinal)
                   FROM billing.tax_profile_components t WHERE t.profile_id = p.id) AS summary
           FROM billing.tax_profiles p
          WHERE p.status = 'APPROVED' AND p.document_type = 'INVOICE' AND (p.effective_to IS NULL OR p.effective_to >= current_date)
          ORDER BY p.profile_key, p.version`,
      );
      const banks = await pool.query<{
        id: string;
        label: string;
        masked_account: string;
        currency: string;
      }>(
        `SELECT id, label, masked_account, currency FROM billing.bank_accounts WHERE active ORDER BY label`,
      );
      const luts = await pool.query<{
        id: string;
        registration_id: string;
        kind: string;
        reference: string;
        valid_from: string;
        valid_to: string;
      }>(
        `SELECT id, registration_id, kind, reference, valid_from::text, valid_to::text FROM billing.export_authorizations
          WHERE status = 'APPROVED' AND valid_to >= current_date ORDER BY valid_from DESC`,
      );
      const rates = await pool.query<{
        id: string;
        from_currency: string;
        to_currency: string;
        rate: string;
        rate_date: string;
        purpose: string;
        source: string;
      }>(
        `SELECT id, from_currency, to_currency, rate::text, rate_date::text, purpose, source FROM billing.exchange_rates
          ORDER BY rate_date DESC, from_currency LIMIT 200`,
      );
      return {
        registrations: regs.rows.map((r) => ({
          id: r.id,
          label: r.label,
          stateCode: r.state_code,
          gstin: r.tax_id,
        })),
        taxRules: rules.rows.map((r) => ({
          id: r.id,
          key: r.profile_key,
          version: r.version,
          jurisdiction: r.jurisdiction,
          treatment: r.treatment,
          summary: r.summary ?? 'No tax',
          effectiveFrom: r.effective_from,
          effectiveTo: r.effective_to,
        })),
        bankAccounts: banks.rows.map((b) => ({
          id: b.id,
          label: b.label,
          maskedAccount: b.masked_account,
          currency: b.currency,
        })),
        exportAuthorizations: luts.rows.map((a) => ({
          id: a.id,
          registrationId: a.registration_id,
          kind: a.kind,
          reference: a.reference,
          validFrom: a.valid_from,
          validTo: a.valid_to,
        })),
        exchangeRates: rates.rows.map((x) => ({
          id: x.id,
          fromCurrency: x.from_currency,
          toCurrency: x.to_currency,
          rate: trimDecimal(x.rate),
          rateDate: x.rate_date,
          purpose: x.purpose,
          source: x.source,
        })),
      };
    },

    /** New draft with defaults; runs inside the caller's (idempotent) transaction. */
    async create(
      c: pg.PoolClient,
      input: Draft,
      actorId: string,
      requestId: string,
    ): Promise<string> {
      const d = await withDefaults(c, input, null);
      const ctx = await loadContext(c, d);
      const refs = referenceIssues(d, ctx, null);
      if (refs.length > 0) throw validation(refs);
      const r = await c.query<{ id: string }>(
        'INSERT INTO billing.invoices (created_by) VALUES ($1) RETURNING id',
        [actorId],
      );
      const id = r.rows[0]?.id ?? '';
      await writeDraft(c, id, d, ctx);
      await audit(c, {
        actorId,
        action: 'invoice.draft_created',
        entityType: 'invoice',
        entityId: id,
        requestId,
      });
      return id;
    },

    getIn: (c: pg.PoolClient, id: string) => getDraft(c, id),

    /** Autosave: replaces the whole draft if `expectedRevision` is current (409 otherwise). */
    async update(id: string, input: Draft, expectedRevision: number) {
      return withTransaction(pool, async (c) => {
        const cur = await c.query<{ state: string; revision: number }>(
          'SELECT state, revision FROM billing.invoices WHERE id = $1 FOR UPDATE',
          [id],
        );
        const row = cur.rows[0];
        if (row === undefined) throw new ApiError('NOT_FOUND');
        assertRevision(row.revision, expectedRevision);
        if (row.state !== 'DRAFT')
          throw fieldError('body', 'not_draft', 'Only drafts can be edited');
        const stored = await storedRefs(c, id);
        const d = await withDefaults(c, input, {
          clientId: stored.clientId,
          lineServices: stored.lineServices,
        });
        const ctx = await loadContext(c, d);
        const refs = referenceIssues(d, ctx, stored);
        if (refs.length > 0) throw validation(refs);
        await c.query('UPDATE billing.invoices SET revision = revision + 1 WHERE id = $1', [id]);
        await writeDraft(c, id, d, ctx);
        return getDraft(c, id);
      });
    },

    /** Calculation of unsaved content: nothing is written. */
    async preview(input: Draft): Promise<z.input<typeof InvoicePreview>> {
      const ctx = await loadContext(pool, input);
      const refs = referenceIssues(input, ctx, null);
      if (refs.length > 0) throw validation(refs);
      const ev = evaluate(input, ctx);
      return {
        lines: (ev.calc?.lines ?? []).map((l, index) => ({
          index,
          gross: l.gross,
          lineDiscount: l.lineDiscount,
          allocatedDiscount: l.allocatedDiscount,
          taxable: l.taxable,
          taxTotal: l.taxTotal,
          lineTotal: l.lineTotal,
        })),
        totals: ev.calc === null ? null : totalsOf(ev.calc),
        calculation:
          ev.calc === null
            ? null
            : { version: ev.calc.calculationVersion, roundingPolicy: ev.calc.roundingPolicy },
        documentType: ev.documentType,
        supplyType: ev.supplyType,
        issues: ev.issues,
      };
    },

    /** Submit validation (SR-04.3): 422 with every problem's path, or what would be submitted. */
    async submitCheck(id: string): Promise<z.input<typeof SubmitCheck>> {
      const draft = await getDraft(pool, id);
      if (draft.state !== 'DRAFT')
        throw fieldError('body', 'not_draft', 'Only drafts can be submitted');
      if (draft.issues.length > 0) throw validation(draft.issues);
      if (draft.totals === null || draft.documentType === null || draft.supplyType === null)
        throw fieldError('body', 'incomplete', 'The draft is incomplete');
      return {
        ready: true,
        documentType: draft.documentType,
        supplyType: draft.supplyType,
        totals: draft.totals,
      };
    },

    async list(q: {
      state?: string;
      clientId?: string;
      limit: number;
      after?: [string, string];
    }): Promise<{ rows: z.input<typeof InvoiceSummary>[]; next: [string, string] | null }> {
      const r = await pool.query<{
        id: string;
        state: z.output<typeof InvoiceSummary>['state'];
        revision: number;
        client_name: string | null;
        number: string | null;
        currency: string | null;
        minor_units: number | null;
        issue_date: string | null;
        due_date: string | null;
        total: string | null;
        paid: string | null;
        bal: string | null;
        overdue: boolean | null;
        updated_at: Date;
        created_key: string;
      }>(
        `SELECT i.id, i.state, i.revision, c.name AS client_name, dn.number, i.currency, cur.minor_units,
                ${DATE('i.issue_date')}, ${DATE('i.due_date')}, i.updated_at,
                bl.paid::text AS paid, bl.balance::text AS bal,
                (bl.state = 'ISSUED' AND bl.balance > 0 AND bl.due_date < (now() AT TIME ZONE coalesce((SELECT timezone FROM billing.company_settings), 'Asia/Kolkata'))::date) AS overdue,
                to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS created_key,
                (SELECT CASE WHEN count(*) = 0 OR count(it.line_total) < count(*) THEN NULL
                             ELSE sum(it.line_total)::text END
                   FROM billing.invoice_items it WHERE it.invoice_id = i.id) AS total
           FROM billing.invoices i
           LEFT JOIN billing.clients c ON c.id = i.client_id
           LEFT JOIN billing.currencies cur ON cur.code = i.currency
           LEFT JOIN billing.document_numbers dn ON dn.invoice_id = i.id
           LEFT JOIN billing.invoice_balances bl ON bl.invoice_id = i.id
          WHERE (($1::text IS NULL AND i.state <> 'DISCARDED') OR i.state = $1)
            AND ($2::uuid IS NULL OR i.client_id = $2)
            AND ($3::text IS NULL OR (to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), i.id::text) < ($3, $4))
          ORDER BY i.created_at DESC, i.id DESC
          LIMIT $5`,
        [
          q.state ?? null,
          q.clientId ?? null,
          q.after?.[0] ?? null,
          q.after?.[1] ?? null,
          q.limit + 1,
        ],
      );
      const rows = r.rows.slice(0, q.limit);
      const last = rows.at(-1);
      return {
        rows: rows.map((x) => ({
          id: x.id,
          state: x.state,
          revision: x.revision,
          number: x.number,
          clientName: x.client_name,
          currency: x.currency,
          issueDate: x.issue_date,
          dueDate: x.due_date,
          total:
            x.total === null || x.minor_units === null
              ? null
              : toFixed(parseDecimal(x.total), x.minor_units),
          balance:
            x.bal === null || x.minor_units === null
              ? null
              : toFixed(parseDecimal(x.bal, { allowNegative: true }), x.minor_units),
          collection: collectionOf(
            x.bal === null || x.paid === null
              ? undefined
              : { paid: x.paid, balance: x.bal, state: x.state },
          ),
          overdue: x.overdue === true,
          updatedAt: iso(x.updated_at) ?? '',
        })),
        next: r.rows.length > q.limit && last !== undefined ? [last.created_key, last.id] : null,
      };
    },
  };
}

/** Collection state from the ledger (SRS-005 §10); cancelled and unissued: not applicable. */
function collectionOf(
  b: { paid: string; balance: string; state: string } | undefined,
): 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' | 'NOT_APPLICABLE' {
  if (b === undefined || b.state !== 'ISSUED') return 'NOT_APPLICABLE';
  const balance = parseDecimal(b.balance, { allowNegative: true });
  const paid = parseDecimal(b.paid, { allowNegative: true });
  if (balance.units <= 0n) return 'PAID';
  return paid.units > 0n ? 'PARTIALLY_PAID' : 'UNPAID';
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function validation(issues: readonly Issue[]): ApiError {
  return new ApiError('VALIDATION_FAILED', {
    fields: issues.map((i) => ({
      path: i.path.startsWith('body') ? i.path : `body.${i.path}`,
      code: i.code,
      message: i.message,
    })),
  });
}

function fieldError(path: string, code: string, message: string): ApiError {
  return validation([{ path, code, message }]);
}

export type InvoiceRepository = ReturnType<typeof createInvoiceRepository>;
