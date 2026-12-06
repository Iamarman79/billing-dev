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
 * IMP-26 credit notes, TX-03 (SR-12.1–2; AT-14): "Credit cap and paid-invoice excess
 * tested; original immutable; conditional IRP gate." Real PostgreSQL, synthetic data.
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
interface Credit {
  id: string;
  state: string;
  revision: number;
  number: string | null;
  total: string;
  taxable: string;
  taxTotal: string;
  applied: string;
  unapplied: string;
  lines: { quantity: string | null; taxable: string; taxes: { code: string; amount: string }[] }[];
}
interface CreditableDto {
  lines: { invoiceItemId: string; remainingQuantity: string | null; remainingTaxable: string }[];
}

const today = localDate(new Date(), 'Asia/Kolkata');
const fy = financialYearOf(today);

describe('credit notes TX-03 (IMP-26)', () => {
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
  const getCredit = async (id: string) =>
    data<Credit>(
      await request(app)
        .get(`/api/v1/credit-notes/${id}`)
        .set(await as('viewer')),
    );
  const invoice = async (id: string) =>
    data<{ state: string; balance: string; paid: string; collection: string; revision: number }>(
      await request(app)
        .get(`/api/v1/invoices/${id}`)
        .set(await as('viewer')),
    );

  /** Draft (staff) → submit → approve (finance) → issue (admin). 4 × 2,500 + 18% = 11,800. */
  async function issuedInvoice(registration = ids.reg): Promise<{ id: string; item: string }> {
    const d = await post('staff', '/invoices', {
      clientId: ids.client,
      registrationId: registration,
      lines: [
        { description: 'Design', quantity: '4', unitPrice: '2500', taxProfileId: ids.profile },
      ],
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const { id, revision } = data<{ id: string; revision: number }>(d);
    expect(
      (await post('staff', `/invoices/${id}/submit`, { expectedRevision: revision }, null)).status,
    ).toBe(200);
    expect(
      (await post('finance', `/invoices/${id}/approve`, { expectedRevision: revision }, null))
        .status,
    ).toBe(200);
    const iss = await post('admin', `/invoices/${id}/issue`, { expectedRevision: revision });
    expect(iss.status, JSON.stringify(iss.body)).toBe(200);
    const cr = data<CreditableDto>(
      await request(app)
        .get(`/api/v1/invoices/${id}/creditable`)
        .set(await as('viewer')),
    );
    return { id, item: cr.lines[0]?.invoiceItemId ?? '' };
  }
  /** Drafted by finance, approved by finance2. */
  async function approvedCredit(invoiceId: string, line: object): Promise<Credit> {
    const res = await post('finance', '/credit-notes', {
      invoiceId,
      reason: 'Service partly not delivered',
      lines: [line],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const c = data<Credit>(res);
    const a = await post(
      'finance2',
      `/credit-notes/${c.id}/approve`,
      { expectedRevision: c.revision },
      null,
    );
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    return data<Credit>(a);
  }

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp26-test',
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
         VALUES ($1, 'INVOICE', $2, $3, 4), ($1, 'CREDIT_NOTE', $2, $4, 4)`,
        [id, fy, `INV/${fy.slice(2)}/`, `CN/${fy.slice(2)}/`],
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
      cursorSecret: 'imp26-cursor-secret-0123456789abcdef', // gitleaks:allow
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

  it('AT-14: credits one of four units pro rata, numbers it, applies it; the original is unchanged', async () => {
    const inv = await issuedInvoice();
    const snapBefore = await pool.query(
      'SELECT payload_hash, total::text FROM billing.invoice_snapshots WHERE invoice_id = $1',
      [inv.id],
    );
    const c = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '1' });
    expect(c).toMatchObject({
      state: 'APPROVED',
      taxable: '2500.00',
      taxTotal: '450.00',
      total: '2950.00',
    });
    expect(c.lines[0]?.taxes).toEqual([
      { code: 'CGST', rate: '9', amount: '225.00' },
      { code: 'SGST', rate: '9', amount: '225.00' },
    ]);
    const key = randomUUID();
    const res = await post(
      'admin',
      `/credit-notes/${c.id}/issue`,
      { expectedRevision: c.revision },
      key,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const issued = data<Credit>(res);
    expect(issued).toMatchObject({
      state: 'ISSUED',
      number: `CN/${fy.slice(2)}/0001`,
      applied: '2950.00',
      unapplied: '0.00',
    });
    expect(await invoice(inv.id)).toMatchObject({ state: 'ISSUED', balance: '8850.00' });
    // A viewer can read it back, frozen.
    expect(await getCredit(c.id)).toMatchObject({
      state: 'ISSUED',
      number: issued.number,
      total: '2950.00',
    });
    // Replaying the same command returns the same credit note and number.
    const replay = await post(
      'admin',
      `/credit-notes/${c.id}/issue`,
      { expectedRevision: c.revision },
      key,
    );
    expect(data<Credit>(replay).number).toBe(issued.number);
    // The original invoice's frozen snapshot is untouched.
    const snapAfter = await pool.query(
      'SELECT payload_hash, total::text FROM billing.invoice_snapshots WHERE invoice_id = $1',
      [inv.id],
    );
    expect(snapAfter.rows).toEqual(snapBefore.rows);
    // What remains creditable: 3 units, 7,500 taxable, 675 per component.
    const cr = data<{
      lines: {
        remainingQuantity: string;
        remainingTaxable: string;
        taxes: { remaining: string }[];
      }[];
    }>(
      await request(app)
        .get(`/api/v1/invoices/${inv.id}/creditable`)
        .set(await as('viewer')),
    );
    expect(cr.lines[0]).toMatchObject({ remainingQuantity: '3', remainingTaxable: '7500.00' });
    expect(cr.lines[0]?.taxes.map((t) => t.remaining)).toEqual(['675.00', '675.00']);
  });

  it('AT-14: refuses credits beyond what remains, by quantity or value', async () => {
    const inv = await issuedInvoice();
    const c = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '3' });
    expect(
      (await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: c.revision })).status,
    ).toBe(200);
    const tooMany = await post('finance', '/credit-notes', {
      invoiceId: inv.id,
      reason: 'Too much',
      lines: [{ invoiceItemId: inv.item, quantity: '2' }],
    });
    expectError(tooMany, 422, 'VALIDATION_FAILED', 'exceeds_quantity');
    const tooMuch = await post('finance', '/credit-notes', {
      invoiceId: inv.id,
      reason: 'Too much',
      lines: [{ invoiceItemId: inv.item, taxable: '2500.01' }],
    });
    expectError(tooMuch, 422, 'VALIDATION_FAILED', 'exceeds_value');
    // The last unit closes the line exactly, tax included.
    const last = await approvedCredit(inv.id, { invoiceItemId: inv.item, taxable: '2500' });
    expect(last).toMatchObject({ taxTotal: '450.00', total: '2950.00' });
    expect(
      (await post('admin', `/credit-notes/${last.id}/issue`, { expectedRevision: last.revision }))
        .status,
    ).toBe(200);
    expect(await invoice(inv.id)).toMatchObject({ balance: '0.00', collection: 'PAID' });
  });

  it('two approved credits racing for the same line: only one is issued', async () => {
    const inv = await issuedInvoice();
    const a = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '3' });
    const b = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '3' });
    const results = await Promise.all([
      post('admin', `/credit-notes/${a.id}/issue`, { expectedRevision: a.revision }),
      post('admin', `/credit-notes/${b.id}/issue`, { expectedRevision: b.revision }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    const loser = results.find((r) => r.status === 422);
    if (loser !== undefined) expectError(loser, 422, 'VALIDATION_FAILED', 'exceeds_quantity');
    expect(await invoice(inv.id)).toMatchObject({ balance: '2950.00' });
  });

  it('a credit on a fully paid invoice stays unapplied; no negative balance (AT-14 excess)', async () => {
    const inv = await issuedInvoice();
    const pay = await post('finance', '/payments', {
      clientId: ids.client,
      amount: '11800',
      currency: 'INR',
      paymentDate: today,
      method: 'BANK',
      reference: 'NEFT-CN-1',
      allocations: [{ invoiceId: inv.id, amount: '11800' }],
    });
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    const c = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '1' });
    const issued = data<Credit>(
      await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: c.revision }),
    );
    expect(issued).toMatchObject({ state: 'ISSUED', applied: '0.00', unapplied: '2950.00' });
    expect(await invoice(inv.id)).toMatchObject({ balance: '0.00', paid: '11800.00' });
    // Partly paid: applies only what is outstanding.
    const inv2 = await issuedInvoice();
    await post('finance', '/payments', {
      clientId: ids.client,
      amount: '10000',
      currency: 'INR',
      paymentDate: today,
      method: 'BANK',
      reference: 'NEFT-CN-2',
      allocations: [{ invoiceId: inv2.id, amount: '10000' }],
    });
    const c2 = await approvedCredit(inv2.id, { invoiceItemId: inv2.item, quantity: '1' });
    expect(
      data<Credit>(
        await post('admin', `/credit-notes/${c2.id}/issue`, { expectedRevision: c2.revision }),
      ),
    ).toMatchObject({
      applied: '1800.00',
      unapplied: '1150.00',
    });
    expect(await invoice(inv2.id)).toMatchObject({ balance: '0.00' });
  });

  it('maker-checker and permissions', async () => {
    const inv = await issuedInvoice();
    const res = await post('finance', '/credit-notes', {
      invoiceId: inv.id,
      reason: 'Discount agreed later',
      lines: [{ invoiceItemId: inv.item, taxable: '100' }],
    });
    const c = data<Credit>(res);
    expectError(
      await post(
        'finance',
        `/credit-notes/${c.id}/approve`,
        { expectedRevision: c.revision },
        null,
      ),
      403,
      'FORBIDDEN',
    );
    expectError(
      await post('staff', '/credit-notes', {
        invoiceId: inv.id,
        reason: 'x y z',
        lines: [{ invoiceItemId: inv.item, taxable: '1' }],
      }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await post('viewer', `/credit-notes/${c.id}/approve`, { expectedRevision: c.revision }, null),
      403,
      'FORBIDDEN',
    );
    // Issuing needs approval of the exact revision; editing an approved one sends it back.
    expectError(
      await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: c.revision }),
      422,
      'VALIDATION_FAILED',
      'not_approved',
    );
    const approved = data<Credit>(
      await post(
        'finance2',
        `/credit-notes/${c.id}/approve`,
        { expectedRevision: c.revision },
        null,
      ),
    );
    const edited = await request(app)
      .patch(`/api/v1/credit-notes/${c.id}`)
      .set(await as('finance'))
      .send({
        expectedRevision: approved.revision,
        lines: [{ invoiceItemId: inv.item, taxable: '200' }],
      });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(data<Credit>(edited)).toMatchObject({
      state: 'DRAFT',
      total: '236.00',
      revision: approved.revision + 1,
    });
    expectError(
      await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: approved.revision }),
      422,
      'VALIDATION_FAILED',
      'not_approved',
    );
    expect(
      (
        await request(app)
          .get(`/api/v1/credit-notes?invoiceId=${inv.id}`)
          .set(await as('viewer'))
      ).status,
    ).toBe(200);
  });

  it('conditional IRP gate: an e-invoicing registration cannot issue credit notes yet', async () => {
    // An e-invoice waits in STATUTORY_PENDING until the IRP registers it (no worker runs
    // here): it is not yet creditable.
    const eInv = await issuedInvoice(ids.eReg);
    expect(await invoice(eInv.id)).toMatchObject({ state: 'STATUTORY_PENDING' });
    expectError(
      await post('finance', '/credit-notes', {
        invoiceId: eInv.id,
        reason: 'Credit on e-invoice',
        lines: [{ invoiceItemId: eInv.item, quantity: '1' }],
      }),
      422,
      'VALIDATION_FAILED',
      'not_issued',
    );
    const inv = await issuedInvoice();
    // And if the registration later requires e-invoicing, issuing is refused.
    const c = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '1' });
    await pool.query(
      'UPDATE billing.tax_registrations SET einvoicing_required = true WHERE id = $1',
      [ids.reg],
    );
    try {
      expectError(
        await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: c.revision }),
        422,
        'VALIDATION_FAILED',
        'statutory_not_available',
      );
    } finally {
      await pool.query(
        'UPDATE billing.tax_registrations SET einvoicing_required = false WHERE id = $1',
        [ids.reg],
      );
    }
  });

  it('an invoice with a credit note or payments cannot be cancelled', async () => {
    const inv = await issuedInvoice();
    const c = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '1' });
    await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: c.revision });
    const { revision } = await invoice(inv.id);
    expectError(
      await post('admin', `/invoices/${inv.id}/cancel`, {
        expectedRevision: revision,
        reason: 'Wrong client',
      }),
      422,
      'VALIDATION_FAILED',
      'has_credit_note',
    );
    const paid = await issuedInvoice();
    await post('finance', '/payments', {
      clientId: ids.client,
      amount: '100',
      currency: 'INR',
      paymentDate: today,
      method: 'UPI',
      reference: 'UPI-CN-1',
      allocations: [{ invoiceId: paid.id, amount: '100' }],
    });
    const p = await invoice(paid.id);
    expectError(
      await post('admin', `/invoices/${paid.id}/cancel`, {
        expectedRevision: p.revision,
        reason: 'Wrong client',
      }),
      422,
      'VALIDATION_FAILED',
      'has_payments',
    );
  });

  it('the database enforces the rules even past the API', async () => {
    const inv = await issuedInvoice();
    const other = await issuedInvoice();
    const c = await approvedCredit(inv.id, { invoiceItemId: inv.item, quantity: '1' });
    await post('admin', `/credit-notes/${c.id}/issue`, { expectedRevision: c.revision });
    const code = async (sql: string, params: unknown[]) =>
      pool.query(sql, params).then(
        () => 'OK',
        (e: unknown) => (e as { code?: string }).code,
      );
    // Issued credit notes and their lines are immutable.
    expect(
      await code(`UPDATE billing.credit_notes SET reason = 'changed' WHERE id = $1`, [c.id]),
    ).toBe('42501');
    expect(
      await code(`UPDATE billing.credit_note_items SET taxable = 1 WHERE credit_note_id = $1`, [
        c.id,
      ]),
    ).toBe('42501');
    expect(await code(`DELETE FROM billing.credit_notes WHERE id = $1`, [c.id])).toBe('42501');
    // A credit applies only to its own invoice; applications are append-only.
    expect(
      await code(
        `INSERT INTO billing.credit_applications (credit_note_id, invoice_id, kind, amount, effective_date, actor_id, request_id)
         VALUES ($1, $2, 'APPLY', 1, $3, $4, $5)`,
        [c.id, other.id, today, people.admin?.id, randomUUID()],
      ),
    ).toBe('23514');
    expect(
      await code(`UPDATE billing.credit_applications SET amount = 1 WHERE credit_note_id = $1`, [
        c.id,
      ]),
    ).toBe('42501');
    // Over-application past the credit total is refused at commit.
    expect(
      await code(
        `INSERT INTO billing.credit_applications (credit_note_id, invoice_id, kind, amount, effective_date, actor_id, request_id)
         VALUES ($1, $2, 'APPLY', 1, $3, $4, $5)`,
        [c.id, inv.id, today, people.admin?.id, randomUUID()],
      ),
    ).toBe('23514');
    // Maker-checker holds in the database too.
    const d = data<Credit>(
      await post('finance', '/credit-notes', {
        invoiceId: inv.id,
        reason: 'Self approve',
        lines: [{ invoiceItemId: inv.item, taxable: '1' }],
      }),
    );
    expect(
      await code(
        `UPDATE billing.credit_notes SET state = 'APPROVED', approved_by = created_by, approved_revision = revision, approved_at = now() WHERE id = $1`,
        [d.id],
      ),
    ).toBe('23514');
    // The credit number came from the credit-note sequence, and the audit trail is complete.
    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM billing.audit_logs WHERE entity_id = $1 ORDER BY event_at`,
      [c.id],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      'credit.drafted',
      'credit.approved',
      'credit.issued',
    ]);
  });
});
