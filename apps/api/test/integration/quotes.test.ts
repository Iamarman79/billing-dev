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

/**
 * IMP-28 quotations, TX-04 (SR-11.1–2; AT-17): "Accepted valid revision converts once;
 * stale/expired blocked; revalidate tax at issue." Real PostgreSQL, synthetic data.
 */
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

describe('quotations TX-04 (IMP-28)', () => {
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
      applicationName: 'imp28-test',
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
      cursorSecret: 'imp28-cursor-secret-0123456789abcdef', // gitleaks:allow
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

  interface QuoteDto {
    id: string;
    number: string | null;
    state: string;
    revision: number;
    totals: { total: string } | null;
    acceptance: { revision: number; reference: string } | null;
    invoiceId: string | null;
    versions: { revision: number }[];
  }
  const addDays = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const quoteBody = (over: object = {}) => ({
    clientId: ids.client,
    registrationId: ids.reg,
    quoteDate: today,
    validUntil: addDays(today, 30),
    currency: 'INR',
    lines: [{ description: 'Design', quantity: '4', unitPrice: '2500', taxProfileId: ids.profile }],
    ...over,
  });
  const patch = async (id: string, body: object, who = 'staff') =>
    request(app)
      .patch(`/api/v1/quotations/${id}`)
      .set(await as(who))
      .send(body);
  async function sharedQuote(): Promise<QuoteDto> {
    const res = await post('staff', '/quotations', quoteBody());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const q = data<QuoteDto>(res);
    const s = await post(
      'staff',
      `/quotations/${q.id}/share`,
      { expectedRevision: q.revision },
      null,
    );
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    return data<QuoteDto>(s);
  }
  const accept = async (q: QuoteDto, revision = q.revision) =>
    post(
      'staff',
      `/quotations/${q.id}/accept`,
      { revision, acceptedOn: today, reference: 'PO-4471 by email' },
      null,
    );

  it('AT-17: shares a numbered version, records exact acceptance, converts once to a linked draft', async () => {
    const q = await sharedQuote();
    expect(q).toMatchObject({
      state: 'SHARED',
      number: `QT/${fy.slice(2)}/0001`,
      totals: { total: '11800.00' },
    });
    const a = await accept(q);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(data<QuoteDto>(a)).toMatchObject({
      state: 'ACCEPTED',
      acceptance: { revision: 1, reference: 'PO-4471 by email' },
    });
    const c1 = await post('staff', `/quotations/${q.id}/convert`, {});
    expect(c1.status, JSON.stringify(c1.body)).toBe(200);
    const converted = data<QuoteDto>(c1);
    expect(converted).toMatchObject({ state: 'CONVERTED' });
    const invoiceId = converted.invoiceId ?? '';
    // A retry, even with a new key, returns the same draft; no second invoice.
    const c2 = await post('staff', `/quotations/${q.id}/convert`, {});
    expect(data<QuoteDto>(c2).invoiceId).toBe(invoiceId);
    const count = await pool.query(
      `SELECT count(*)::int AS n FROM billing.invoices i JOIN billing.quotation_versions v ON v.id = i.source_quote_version_id WHERE v.quotation_id = $1`,
      [q.id],
    );
    expect(count.rows[0]).toEqual({ n: 1 });
    // The draft carries the quote's lines and is an ordinary draft (tax rechecked at issue).
    const inv = data<{
      state: string;
      lines: { quantity: string; unitPrice: string }[];
      totals: { total: string } | null;
    }>(
      await request(app)
        .get(`/api/v1/invoices/${invoiceId}`)
        .set(await as('staff')),
    );
    expect(inv.state).toBe('DRAFT');
    expect(inv.lines).toHaveLength(1);
    expect(inv.totals?.total).toBe('11800.00');
    // A converted quotation is final.
    expectError(
      await patch(q.id, { ...quoteBody(), expectedRevision: converted.revision }),
      422,
      'VALIDATION_FAILED',
      'converted',
    );
  });

  it('AT-17: a new revision voids acceptance; the old revision cannot be accepted or converted', async () => {
    const q = await sharedQuote();
    expect((await accept(q)).status).toBe(200);
    const revised = await patch(q.id, {
      ...quoteBody({
        lines: [
          { description: 'Design', quantity: '5', unitPrice: '2500', taxProfileId: ids.profile },
        ],
      }),
      expectedRevision: 1,
    });
    expect(revised.status, JSON.stringify(revised.body)).toBe(200);
    const r2 = data<QuoteDto>(revised);
    expect(r2).toMatchObject({ state: 'DRAFT', revision: 2, acceptance: null, number: q.number });
    expectError(
      await post('staff', `/quotations/${q.id}/convert`, {}),
      422,
      'VALIDATION_FAILED',
      'not_accepted',
    );
    const s2 = data<QuoteDto>(
      await post('staff', `/quotations/${q.id}/share`, { expectedRevision: 2 }, null),
    );
    expect(s2).toMatchObject({ state: 'SHARED', totals: { total: '14750.00' }, number: q.number });
    expectError(await accept(q, 1), 422, 'VALIDATION_FAILED', 'stale_revision');
    expect((await accept(s2, 2)).status).toBe(200);
    expect(s2.versions.map((v) => v.revision)).toEqual([2, 1]);
  });

  it('expired and declined quotes are blocked', async () => {
    const old = data<QuoteDto>(
      await post(
        'staff',
        '/quotations',
        quoteBody({ quoteDate: addDays(today, -40), validUntil: addDays(today, -10) }),
      ),
    );
    expectError(
      await post('staff', `/quotations/${old.id}/share`, { expectedRevision: 1 }, null),
      422,
      'VALIDATION_FAILED',
      'expired',
    );
    const q = await sharedQuote();
    const d = await post(
      'staff',
      `/quotations/${q.id}/decline`,
      { expectedRevision: 1, reason: 'Budget cut' },
      null,
    );
    expect(data<QuoteDto>(d).state).toBe('DECLINED');
    expectError(await accept(q), 422, 'VALIDATION_FAILED', 'not_shared');
    expectError(
      await post('staff', `/quotations/${q.id}/convert`, {}),
      422,
      'VALIDATION_FAILED',
      'not_accepted',
    );
  });

  it('concurrent conversions create exactly one invoice', async () => {
    const q = await sharedQuote();
    await accept(q);
    const results = await Promise.all([
      post('staff', `/quotations/${q.id}/convert`, {}),
      post('finance', `/quotations/${q.id}/convert`, {}),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const ids2 = results.map((r) => data<QuoteDto>(r).invoiceId);
    expect(ids2[0]).toBe(ids2[1]);
  });

  it('permissions and database guards', async () => {
    expectError(await post('viewer', '/quotations', quoteBody()), 403, 'FORBIDDEN');
    expect(
      (
        await request(app)
          .get('/api/v1/quotations')
          .set(await as('viewer'))
      ).status,
    ).toBe(403);
    const q = await sharedQuote();
    const code = async (sql: string, params: unknown[]) =>
      pool.query(sql, params).then(
        () => 'OK',
        (e: unknown) => (e as { code?: string }).code,
      );
    expect(
      await code(`UPDATE billing.quotation_versions SET notes = 'x' WHERE quotation_id = $1`, [
        q.id,
      ]),
    ).toBe('42501');
    expect(
      await code(
        `UPDATE billing.quotation_items SET unit_price = 1 WHERE quotation_version_id IN (SELECT id FROM billing.quotation_versions WHERE quotation_id = $1)`,
        [q.id],
      ),
    ).toBe('42501');
    expect(
      await code(`UPDATE billing.quotations SET state = 'CONVERTED' WHERE id = $1`, [q.id]),
    ).toBe('42501');
    expect(await code(`DELETE FROM billing.quotations WHERE id = $1`, [q.id])).toBe('42501');
    const list = data<{ id: string }[]>(
      await request(app)
        .get('/api/v1/quotations')
        .set(await as('finance')),
    );
    expect(list.map((x) => x.id)).toContain(q.id);
  });
});
