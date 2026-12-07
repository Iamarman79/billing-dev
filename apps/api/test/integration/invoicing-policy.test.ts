import { randomUUID } from 'node:crypto';
import { createRuntimePool } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { createLogger } from '@billing/shared';
import { ErrorEnvelope, MFA_REQUIRED_ROLES } from '@billing/validation';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createIdentityRepository } from '../../src/identity/repository.js';
import { createSupabaseTokenVerifier } from '../../src/identity/token-verifier.js';
import { registerApiRoutes } from '../../src/routes.js';
import { financialYearOf, localDate } from '../../src/settings/repository.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/** Configurable international checks: strict by default, relaxed per company, audited. */
function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}
interface Person {
  sub: string;
  email: string;
  id: string;
}
const today = localDate(new Date(), 'Asia/Kolkata');
const fy = financialYearOf(today);

describe('international invoicing policy (Settings → Invoicing)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, Person> = {};
  const ids = { client: '', reg: '', eReg: '', profile: '' };

  const as = async (who: string) => {
    const p = people[who];
    if (p === undefined) throw new Error(who);
    return {
      Authorization: `Bearer ${await issuer.mint({ sub: p.sub, email: p.email, aal: 'aal2', authAgeSeconds: 60 })}`,
    };
  };
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed cast helper for response bodies
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  function expectError(res: request.Response, status: number, code: string, field?: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(ErrorEnvelope.safeParse(res.body).success).toBe(true);
    const e = (res.body as { error: { code: string; fields: { path: string; code: string }[] } })
      .error;
    expect(e.code).toBe(code);
    if (field !== undefined) expect(e.fields.map((f) => f.code)).toContain(field);
    return e;
  }
  const post = async (
    who: string,
    path: string,
    body: object,
    key: string | null = randomUUID(),
  ) => {
    const req = request(app)
      .post(`/api/v1${path}`)
      .set(await as(who));
    return (key === null ? req : req.set('Idempotency-Key', key)).send(body);
  };
  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'policy-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    issuer = await createTestIssuer();
    for (const [key, role] of [
      ['staff', 'STAFF'],
      ['finance', 'FINANCE'],
      ['finance2', 'FINANCE'],
      ['admin', 'ADMIN'],
      ['viewer', 'VIEWER'],
    ] as const) {
      const sub = randomUUID();
      const r = await pool.query<{ id: string }>(
        `WITH u AS (INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, $3) RETURNING id),
              ur AS (INSERT INTO billing.user_roles (user_id, role_id) SELECT u.id, r.id FROM u, billing.roles r WHERE r.code = $4)
         SELECT id FROM u`,
        [sub, `${key}@example.test`, `Synthetic ${key}`, role],
      );
      people[key] = { sub, email: `${key}@example.test`, id: r.rows[0]?.id ?? '' };
    }
    const uid = people.admin?.id ?? '';
    await pool.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    const v = await pool.query<{ id: string }>(
      `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by)
       VALUES (1, 'Synthetic Pvt Ltd', '{"line1":"1 Road","city":"Pune","stateCode":"27","country":"IN"}', 'IN', $1) RETURNING id`,
      [uid],
    );
    await pool.query(
      `UPDATE billing.company_versions SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
      [v.rows[0]?.id, uid],
    );
    await pool.query(`UPDATE billing.company_settings SET current_version_id = $1`, [
      v.rows[0]?.id,
    ]);
    const reg = async (key: string, gstin: string, einvoicing: boolean) => {
      const id =
        (
          await pool.query<{ id: string }>(
            `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from, einvoicing_required)
             VALUES ($1, $1, 'IN_GST', $2, '27', 'IN', '2026-04-01', $3) RETURNING id`,
            [key, gstin, einvoicing],
          )
        ).rows[0]?.id ?? '';
      await pool.query(
        `UPDATE billing.tax_registrations SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
        [id, uid],
      );
      await pool.query(
        `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, padding)
         VALUES ($1, 'INVOICE', $2, $3, 4), ($1, 'QUOTATION', $2, $4, 4)`,
        [id, fy, `INV/${fy.slice(2)}/`, `QT/${fy.slice(2)}/`],
      );
      return id;
    };
    ids.reg = await reg('MH', '27AAPFU0939F1ZV', false);
    ids.eReg = await reg('MH-E', '27AAPFU0939F2ZU', true);
    ids.profile =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy)
           VALUES ('TEST-GST-18-INTRA', 1, 'IN_GST', 'TAXABLE', 'INVOICE', '2026-04-01', 'TEST ONLY', 'HALF_UP_COMPONENT') RETURNING id`,
        )
      ).rows[0]?.id ?? '';
    await pool.query(
      `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal) VALUES ($1, 'CGST', 9, 1), ($1, 'SGST', 9, 2)`,
      [ids.profile],
    );
    await pool.query(
      `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
      [ids.profile, uid],
    );
    ids.client =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ('Acme Synthetic', 'IN', 'UNREGISTERED', 'INR', $1) RETURNING id`,
          [uid],
        )
      ).rows[0]?.id ?? '';
    await pool.query(
      `INSERT INTO billing.client_addresses (client_id, kind, line1, city, state_code, country, is_default) VALUES ($1, 'BILLING', '1 Road', 'Pune', '27', 'IN', true)`,
      [ids.client],
    );
    const identity = createIdentityRepository(pool);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: 'policy-cursor-secret-0123456789abcdef', // gitleaks:allow
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (i) => identity.loadPrincipal(i),
      mfaRoles: MFA_REQUIRED_ROLES,
      routes: (router, ctx) => {
        registerApiRoutes(router, ctx, {
          pool,
          identity,
          idp: undefined,
          cipher: undefined,
          webAppUrl: 'http://localhost:5173',
        });
      },
    });
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  const preview = async (body: object) => {
    const res = await post('staff', '/invoices/preview', body, null);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return data<{ issues: { path: string; code: string }[] }>(res).issues.map(
      (i) => `${i.path}:${i.code}`,
    );
  };
  const put = async (who: string, body: object) =>
    request(app)
      .put('/api/v1/settings/invoicing-policy')
      .set(await as(who))
      .send(body);

  it('strict by default; an admin can relax international checks; GST stays strict; audited', async () => {
    await pool.query(`UPDATE billing.currencies SET enabled = true WHERE code = 'USD'`);
    const usClient =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ('Globex Inc', 'US', 'UNREGISTERED', 'USD', $1) RETURNING id`,
          [people.admin?.id],
        )
      ).rows[0]?.id ?? '';
    const rateId =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.exchange_rates (from_currency, to_currency, rate, rate_date, source, purpose, approved_by)
           VALUES ('USD', 'INR', 85, $1, 'TEST', 'REPORTING', $2) RETURNING id`,
          [today, people.admin?.id],
        )
      ).rows[0]?.id ?? '';
    const foreign = {
      clientId: usClient,
      registrationId: ids.reg,
      mode: 'INTERNATIONAL',
      currency: 'USD',
      issueDate: today,
      dueDate: today,
      placeOfSupply: 'OUTSIDE_INDIA',
      reportingRateId: rateId,
      lines: [{ description: 'Consulting', quantity: '10', unitPrice: '100' }],
    };
    const strict = await preview(foreign);
    expect(strict).toEqual(
      expect.arrayContaining([
        'lines.0.taxProfileId:required',
        'exportEligibility:required',
        'statutoryRateId:required',
      ]),
    );
    const policy = {
      internationalTaxRuleRequired: false,
      exportEligibilityRequired: false,
      lutRequired: false,
      statutoryRateRequired: false,
    };
    expectError(await put('finance', policy), 403, 'FORBIDDEN');
    const ok = await put('admin', policy);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(data<object>(ok)).toEqual(policy);
    expect(await preview(foreign)).toEqual([]);
    // GST invoices still need a tax rule on every line.
    expect(
      await preview({
        clientId: ids.client,
        registrationId: ids.reg,
        mode: 'GST',
        currency: 'INR',
        issueDate: today,
        dueDate: today,
        placeOfSupply: '27',
        lines: [{ description: 'Design', quantity: '1', unitPrice: '100' }],
      }),
    ).toContain('lines.0.taxProfileId:required');
    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM billing.audit_logs WHERE action = 'settings.invoicing_policy_changed'`,
    );
    expect(audits.rows).toHaveLength(1);
    expectError(await put('admin', { ...policy, extra: true }), 422, 'VALIDATION_FAILED');
  });

  it('admins add exempt and foreign VAT rules; the engine applies them per mode (tax rules)', async () => {
    const usClient =
      (await pool.query<{ id: string }>(`SELECT id FROM billing.clients WHERE name = 'Globex Inc'`))
        .rows[0]?.id ?? '';
    const rateId =
      (await pool.query<{ id: string }>(`SELECT id FROM billing.exchange_rates LIMIT 1`)).rows[0]
        ?.id ?? '';
    const rule = async (who: string, body: object) => post(who, '/settings/tax-rules', body, null);
    const vatBody = {
      kind: 'FOREIGN_VAT',
      name: 'UK VAT 20',
      rate: '20',
      effectiveFrom: '2026-04-01',
      reason: 'UK client, VAT registered supplier',
    };
    expectError(await rule('finance', vatBody), 403, 'FORBIDDEN');
    expectError(await rule('admin', { ...vatBody, rate: undefined }), 422, 'VALIDATION_FAILED');
    const vat = await rule('admin', vatBody);
    expect(vat.status, JSON.stringify(vat.body)).toBe(201);
    const v = data<{ id: string; key: string; summary: string; status: string }>(vat);
    expect(v).toMatchObject({ key: 'UK-VAT-20', summary: 'FOREIGN_VAT 20%', status: 'APPROVED' });
    expectError(await rule('admin', vatBody), 422, 'VALIDATION_FAILED', 'duplicate');
    const exIntl = data<{ id: string; summary: string }>(
      await rule('admin', {
        kind: 'EXEMPT_INTERNATIONAL',
        name: 'Export exempt',
        effectiveFrom: '2026-04-01',
        reason: 'Outside the scope of Indian GST',
      }),
    );
    expect(exIntl.summary).toBe('No tax');
    const exDom = data<{ id: string }>(
      await rule('admin', {
        kind: 'EXEMPT_NON_GST',
        name: 'Non GST exempt',
        effectiveFrom: '2026-04-01',
        reason: 'Supplier not registered for GST',
      }),
    );

    const intl = (taxProfileId: string) => ({
      clientId: usClient,
      registrationId: ids.reg,
      mode: 'INTERNATIONAL',
      currency: 'USD',
      issueDate: today,
      dueDate: today,
      placeOfSupply: 'OUTSIDE_INDIA',
      reportingRateId: rateId,
      lines: [{ description: 'Consulting', quantity: '10', unitPrice: '100', taxProfileId }],
    });
    const totalsOf = async (body: object) => {
      const res = await post('staff', '/invoices/preview', body, null);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return data<{ issues: unknown[]; totals: { taxTotal: string; total: string } }>(res);
    };
    const withVat = await totalsOf(intl(v.id));
    expect(withVat.issues).toEqual([]);
    expect(withVat.totals).toMatchObject({ taxTotal: '200.00', total: '1200.00' });
    const exempt = await totalsOf(intl(exIntl.id));
    expect(exempt.issues).toEqual([]);
    expect(exempt.totals).toMatchObject({ taxTotal: '0.00', total: '1000.00' });
    const domestic = {
      clientId: ids.client,
      registrationId: ids.reg,
      mode: 'NON_GST',
      currency: 'INR',
      issueDate: today,
      dueDate: today,
      lines: [{ description: 'Design', quantity: '1', unitPrice: '500', taxProfileId: exDom.id }],
    };
    expect((await totalsOf(domestic)).issues).toEqual([]);
    // Foreign VAT is never charged on a domestic non-GST invoice.
    expect(
      await preview({
        ...domestic,
        lines: [{ description: 'Design', quantity: '1', unitPrice: '500', taxProfileId: v.id }],
      }),
    ).toContain('lines.0.taxProfileId:taxable_in_non_gst');

    // Retiring removes it from the invoice editor; the name can then be reused.
    const retired = await post('admin', `/settings/tax-rules/${v.id}/retire`, {}, null);
    expect(data<{ status: string }>(retired).status).toBe('RETIRED');
    const options = await request(app)
      .get('/api/v1/invoices/options')
      .set(await as('staff'));
    const offered = (options.body as { data: { taxRules: { id: string }[] } }).data.taxRules;
    expect(offered.map((r) => r.id)).not.toContain(v.id);
    expect(offered.map((r) => r.id)).toContain(exIntl.id);
    expect((await rule('admin', { ...vatBody, rate: '19' })).status).toBe(201);
    const list = await request(app)
      .get('/api/v1/settings/tax-rules')
      .set(await as('admin'));
    expect(list.status).toBe(200);
    expect(
      (list.body as { data: { key: string; version: number; status: string }[] }).data.filter(
        (r) => r.key === 'UK-VAT-20',
      ),
    ).toEqual([
      expect.objectContaining({ version: 2, status: 'APPROVED' }),
      expect.objectContaining({ version: 1, status: 'RETIRED' }),
    ]);
    const audits = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM billing.audit_logs WHERE action LIKE 'settings.tax_rule_%'`,
    );
    expect(audits.rows[0]?.n).toBe('5');
  });
});
