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
import { createInvoiceLifecycle } from '../../src/invoices/lifecycle.js';
import { createInvoiceRepository } from '../../src/invoices/repository.js';
import { registerInvoiceRoutes } from '../../src/invoices/routes.js';
import { registerPaymentRoutes } from '../../src/payments/payments.js';
import { registerReceiptRoutes } from '../../src/payments/receipts.js';
import { registerDashboardRoutes } from '../../src/dashboard/dashboard.js';
import { financialYearOf, localDate } from '../../src/settings/repository.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/**
 * IMP-21 acceptance: "10k fixture: 3k+2k leaves 5k; reversal restores 7k; no
 * over-allocation or second reversal" (SR-08/X03; AT-12/13). Real PostgreSQL + tokens.
 */
const financialYearNow = (): string => financialYearOf(localDate(new Date(), 'Asia/Kolkata'));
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
interface PaymentDto {
  id: string;
  amount: string;
  allocated: string;
  available: string;
  reversed: boolean;
  allocations: { kind: string; amount: string }[];
  possibleDuplicates: unknown[];
}

describe('payments ledger TX-02 (IMP-21)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, Person> = {};
  const ids = { client: '', other: '', reg: '', version: '', seq: '' };
  let ordinal = 0;

  const as = async (who: string) => {
    const p = people[who];
    if (p === undefined) throw new Error(who);
    return {
      Authorization: `Bearer ${await issuer.mint({ sub: p.sub, email: p.email, aal: 'aal2', authAgeSeconds: 60 })}`,
    };
  };
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed cast helper for response bodies
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  function expectError(res: request.Response, status: number, code: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(ErrorEnvelope.safeParse(res.body).success).toBe(true);
    const e = (res.body as { error: { code: string; fields: { path: string; code: string }[] } })
      .error;
    expect(e.code).toBe(code);
    return e;
  }
  const pay = async (body: object, who = 'finance', key = randomUUID()) =>
    request(app)
      .post('/api/v1/payments')
      .set(await as(who))
      .set('Idempotency-Key', key)
      .send(body);
  const balance = async (invoiceId: string) =>
    data<{ balance: string; paid: string; collection: string }>(
      await request(app)
        .get(`/api/v1/invoices/${invoiceId}`)
        .set(await as('viewer')),
    );

  /** An issued invoice for `client` with a frozen total. */
  async function issued(total: string, client = ids.client, currency = 'INR'): Promise<string> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const id =
        (
          await c.query<{ id: string }>(
            `INSERT INTO billing.invoices (created_by, client_id, registration_id, company_version_id, currency, issue_date, due_date)
           VALUES ($1, $2, $3, $4, $5, '2026-11-01', '2026-11-15') RETURNING id`,
            [people.finance?.id, client, ids.reg, ids.version, currency],
          )
        ).rows[0]?.id ?? '';
      await c.query(`UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = $1`, [id]);
      await c.query(`UPDATE billing.invoices SET state = 'APPROVED' WHERE id = $1`, [id]);
      ordinal += 1;
      await c.query(
        `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, invoice_id)
         VALUES ($1, $2, '2026-27', $3, $4, 'ISSUED', $5)`,
        [ids.seq, ids.reg, ordinal, `INV/26-27/${String(ordinal).padStart(4, '0')}`, id],
      );
      await c.query(
        `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                gross, line_discount, document_discount, taxable, tax_total, total, currency, reporting_currency, reporting_rate, reporting_rate_id, reporting_total)
         VALUES ($1, 1, '{"schemaVersion":1}', $2, 'v', 'p', $3, 0, 0, $3, 0, $3, $4, 'INR', $5, $6, $3::numeric * $5)`,
        [
          id,
          'a'.repeat(64),
          total,
          currency,
          currency === 'INR' ? 1 : 85,
          currency === 'INR'
            ? null
            : (
                await c.query<{ id: string }>(
                  `INSERT INTO billing.exchange_rates (from_currency, to_currency, rate, rate_date, source, purpose, approved_by)
           VALUES ($1, 'INR', 85, '2026-10-31', $2, 'REPORTING', $3) RETURNING id`,
                  [currency, `TEST ${randomUUID()}`, people.finance?.id],
                )
              ).rows[0]?.id,
        ],
      );
      await c.query(
        `UPDATE billing.invoices SET state = 'ISSUED', issued_at = now() WHERE id = $1`,
        [id],
      );
      await c.query('COMMIT');
      return id;
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    } finally {
      c.release();
    }
  }

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp21-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    issuer = await createTestIssuer();
    for (const [key, role] of [
      ['finance', 'FINANCE'],
      ['staff', 'STAFF'],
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
    const uid = people.finance?.id;
    ids.reg =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from) VALUES ('MH', 'MH', 'IN_GST', '27AAPFU0939F1ZV', '27', 'IN', '2026-04-01') RETURNING id`,
        )
      ).rows[0]?.id ?? '';
    await pool.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    ids.version =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by) VALUES (1, 'Synthetic', '{"line1":"1","city":"Pune","country":"IN"}', 'IN', $1) RETURNING id`,
          [uid],
        )
      ).rows[0]?.id ?? '';
    const client = async (name: string) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ($1, 'IN', 'UNREGISTERED', 'INR', $2) RETURNING id`,
          [name, uid],
        )
      ).rows[0]?.id ?? '';
    ids.client = await client('Acme Synthetic');
    ids.other = await client('Other Synthetic');
    ids.seq =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, padding) VALUES ($1, 'INVOICE', '2026-27', 'INV/26-27/', 4) RETURNING id`,
          [ids.reg],
        )
      ).rows[0]?.id ?? '';

    const identity = createIdentityRepository(pool);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: 'imp21-cursor-secret-0123456789abcdef', // gitleaks:allow
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (i) => identity.loadPrincipal(i),
      mfaRoles: MFA_REQUIRED_ROLES,
      routes: (router, ctx) => {
        registerPaymentRoutes(router, { pool, logger: ctx.logger, cursorSecret: ctx.cursorSecret });
        registerDashboardRoutes(router, { pool, logger: ctx.logger });
        registerReceiptRoutes(router, { pool, logger: ctx.logger });
        const repo = createInvoiceRepository(pool);
        registerInvoiceRoutes(router, {
          repo,
          lifecycle: createInvoiceLifecycle(pool, repo),
          pool,
          logger: ctx.logger,
          cursorSecret: ctx.cursorSecret,
        });
      },
    });
  });
  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  const base = (over: object = {}) => ({
    clientId: ids.client,
    amount: '3000',
    currency: 'INR',
    paymentDate: '2026-11-20',
    method: 'UPI',
    reference: 'UTR123',
    ...over,
  });

  it('the spec fixture: 10k invoice, 3k + 2k leaves 5k; reversing 2k restores 7k', async () => {
    const inv = await issued('10000');
    const p1 = await pay(base({ allocations: [{ invoiceId: inv, amount: '3000' }] }));
    expect(p1.status, JSON.stringify(p1.body)).toBe(201);
    const p2 = data<PaymentDto>(
      await pay(
        base({
          amount: '2000',
          reference: 'UTR456',
          allocations: [{ invoiceId: inv, amount: '2000' }],
        }),
      ),
    );
    expect(await balance(inv)).toMatchObject({
      paid: '5000.00',
      balance: '5000.00',
      collection: 'PARTIALLY_PAID',
    });
    const rev = await request(app)
      .post(`/api/v1/payments/${p2.id}/reverse`)
      .set(await as('finance'))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Bounced', effectiveDate: '2026-11-21' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(data<PaymentDto>(rev)).toMatchObject({
      reversed: true,
      allocated: '0.00',
      available: '0.00',
    });
    expect(await balance(inv)).toMatchObject({ paid: '3000.00', balance: '7000.00' });
    // A second reversal is refused (and a retry with the same key replays harmlessly).
    expectError(
      await request(app)
        .post(`/api/v1/payments/${p2.id}/reverse`)
        .set(await as('finance'))
        .set('Idempotency-Key', randomUUID())
        .send({ reason: 'Again' }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('never over-allocates a payment or overpays an invoice; excess stays unapplied', async () => {
    const inv = await issued('1000');
    expectError(
      await pay(base({ amount: '500', allocations: [{ invoiceId: inv, amount: '600' }] })),
      422,
      'VALIDATION_FAILED',
    );
    const over = expectError(
      await pay(base({ amount: '5000', allocations: [{ invoiceId: inv, amount: '1500' }] })),
      422,
      'VALIDATION_FAILED',
    );
    expect(over.fields[0]).toMatchObject({
      path: 'body.allocations.0.amount',
      code: 'exceeds_balance',
    });
    const p = data<PaymentDto>(
      await pay(
        base({
          amount: '5000',
          reference: 'NEFT1',
          allocations: [{ invoiceId: inv, amount: '1000' }],
        }),
      ),
    );
    expect(p).toMatchObject({ allocated: '1000.00', available: '4000.00' }); // excess is unapplied credit
    expect(await balance(inv)).toMatchObject({ balance: '0.00', collection: 'PAID' });
    const inv2 = await issued('3000');
    const more = await request(app)
      .post(`/api/v1/payments/${p.id}/allocations`)
      .set(await as('finance'))
      .send({ allocations: [{ invoiceId: inv2, amount: '3000' }] });
    expect(data<PaymentDto>(more)).toMatchObject({ available: '1000.00' });
    expectError(
      await request(app)
        .post(`/api/v1/payments/${p.id}/allocations`)
        .set(await as('finance'))
        .send({ allocations: [{ invoiceId: await issued('5000'), amount: '1500' }] }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('rejects the wrong client, a non-issued invoice and future dates; requires references', async () => {
    const otherInv = await issued('1000', ids.other);
    const e = expectError(
      await pay(base({ allocations: [{ invoiceId: otherInv, amount: '100' }] })),
      422,
      'VALIDATION_FAILED',
    );
    expect(e.fields[0]?.code).toBe('wrong_client');
    expectError(
      await pay(base({ allocations: [{ invoiceId: randomUUID(), amount: '100' }] })),
      422,
      'VALIDATION_FAILED',
    );
    expectError(await pay(base({ paymentDate: '2999-01-01' })), 422, 'VALIDATION_FAILED');
    expectError(await pay(base({ reference: undefined })), 422, 'VALIDATION_FAILED');
    expectError(await pay(base({ amount: '10.005' })), 422, 'VALIDATION_FAILED'); // INR has 2 decimals
    expect((await pay(base({ method: 'CASH', reference: undefined }))).status).toBe(201);
  });

  it('concurrent allocations to one invoice cannot overpay it', async () => {
    const inv = await issued('10000');
    const results = await Promise.all(
      [1, 2, 3].map((i) =>
        pay(
          base({
            amount: '6000',
            reference: `RACE${String(i)}`,
            allocations: [{ invoiceId: inv, amount: '6000' }],
          }),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await balance(inv)).toMatchObject({ balance: '4000.00' });
  });

  it('is idempotent, warns about likely duplicates, and is permissioned', async () => {
    const key = randomUUID();
    const a = data<PaymentDto>(await pay(base({ reference: 'DUP1' }), 'finance', key));
    const replay = data<PaymentDto>(await pay(base({ reference: 'DUP1' }), 'finance', key));
    expect(replay.id).toBe(a.id);
    const dup = data<PaymentDto>(await pay(base({ reference: 'DUP1' })));
    expect(dup.possibleDuplicates.length).toBeGreaterThan(0);
    expectError(await pay(base(), 'staff'), 403, 'FORBIDDEN');
    expectError(await pay(base(), 'viewer'), 403, 'FORBIDDEN');
    expect(
      (
        await request(app)
          .get('/api/v1/payments')
          .set(await as('viewer'))
      ).status,
    ).toBe(403); // payment.read is finance/admin
  });

  it('dashboard reconciles with the ledger, per currency (IMP-23)', async () => {
    await pool.query(`UPDATE billing.currencies SET enabled = true WHERE code = 'USD'`);
    await issued('250', ids.client, 'USD'); // must not be mixed into INR
    const res = await request(app)
      .get('/api/v1/dashboard')
      .set(await as('viewer'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = data<{
      currencies: {
        currency: string;
        billed: string;
        collected: string;
        outstanding: string;
        overdue: string;
        overdueCount: number;
      }[];
    }>(res);
    const inr = d.currencies.find((c) => c.currency === 'INR');
    const usd = d.currencies.find((c) => c.currency === 'USD');
    const units = (v: string | undefined) => BigInt((v ?? '0').replace('.', ''));
    expect(units(inr?.billed) - units(inr?.collected)).toBe(units(inr?.outstanding)); // billed − collected = outstanding
    const ledger = await pool.query<{ outstanding: string; overdue_count: string }>(
      `SELECT sum(balance)::numeric(20,2)::text AS outstanding, count(*) FILTER (WHERE balance > 0)::text AS overdue_count
         FROM billing.invoice_balances WHERE currency = 'INR' AND state = 'ISSUED'`,
    );
    expect(inr?.outstanding).toBe(ledger.rows[0]?.outstanding);
    expect(inr?.overdue).toBe(inr?.outstanding); // all fixtures are past due
    expect(inr?.overdueCount).toBe(Number(ledger.rows[0]?.overdue_count));
    expect(usd).toMatchObject({ billed: '250.00', outstanding: '250.00' });
  });

  it('keeps the ledger immutable, even for the owner', async () => {
    const owner = await db.connect('migrator');
    try {
      await expect(owner.query('UPDATE billing.payments SET amount = 1')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(owner.query('DELETE FROM billing.payment_allocations')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await owner.end();
    }
  });

  it('AT-15: one numbered receipt per payment; reversal keeps it, marked reversed', async () => {
    await pool.query(
      `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, padding)
       VALUES ($1, 'RECEIPT', $2, 'RCT/', 4)`,
      [ids.reg, financialYearNow()],
    );
    await pool.query(
      `UPDATE billing.tax_registrations SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
      [ids.reg, people.finance?.id],
    );
    const inv = await issued('1000');
    const p = data<PaymentDto>(
      await pay(
        base({
          amount: '1500',
          reference: 'RCT-1',
          allocations: [{ invoiceId: inv, amount: '1000' }],
        }),
      ),
    );
    const issue = async (key = randomUUID()) =>
      request(app)
        .post(`/api/v1/payments/${p.id}/receipt`)
        .set(await as('finance'))
        .set('Idempotency-Key', key)
        .send({ registrationId: ids.reg });
    const key = randomUUID();
    const r = await issue(key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(data<object>(r)).toMatchObject({
      number: 'RCT/0001',
      status: 'VALID',
      amount: '1500.00',
      unapplied: '500.00',
      allocations: [{ amount: '1000.00' }],
    });
    expect((await issue(key)).status).toBe(201); // replay
    expectError(await issue(), 422, 'VALIDATION_FAILED'); // one receipt only
    await request(app)
      .post(`/api/v1/payments/${p.id}/reverse`)
      .set(await as('finance'))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Bounced' });
    const after = await request(app)
      .get(`/api/v1/payments/${p.id}/receipt`)
      .set(await as('finance'));
    expect(data<object>(after)).toMatchObject({
      number: 'RCT/0001',
      status: 'REVERSED',
      amount: '1500.00',
    });
  });

  it('AT-15: settlements keep fees out of principal and flag mismatches', async () => {
    const inv = await issued('1000');
    const p = data<PaymentDto>(
      await pay(
        base({
          amount: '1000',
          reference: 'STL-1',
          allocations: [{ invoiceId: inv, amount: '1000' }],
        }),
      ),
    );
    const settle = async (body: object) =>
      request(app)
        .post(`/api/v1/payments/${p.id}/settlements`)
        .set(await as('finance'))
        .send(body);
    // Gross differs from the payment: cannot be "reconciled".
    expectError(
      await settle({
        expectedVersion: 0,
        status: 'RECONCILED',
        settlementDate: '2026-11-21',
        gross: '990',
        fee: '10',
      }),
      422,
      'VALIDATION_FAILED',
    );
    expectError(
      await settle({ expectedVersion: 0, status: 'DISCREPANCY', gross: '990', fee: '0' }),
      422,
      'VALIDATION_FAILED',
    ); // reason needed
    const ok = await settle({
      expectedVersion: 0,
      status: 'RECONCILED',
      settlementDate: '2026-11-21',
      gross: '1000',
      fee: '12.50',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(data<object[]>(ok)[0]).toMatchObject({
      version: 1,
      status: 'RECONCILED',
      gross: '1000.00',
      fee: '12.50',
      net: '987.50',
    });
    // The fee does not reduce what the invoice received.
    expect(await balance(inv)).toMatchObject({ paid: '1000.00', balance: '0.00' });
    // Stale version → conflict; history is appended, never changed.
    expect((await settle({ expectedVersion: 0, status: 'UNRECONCILED' })).status).toBe(409);
    expectError(
      await settle({
        expectedVersion: 1,
        status: 'RECONCILED',
        settlementDate: '2026-11-21',
        gross: '1000',
        fee: '20',
        rateId: randomUUID(),
      }),
      422,
      'VALIDATION_FAILED',
    );
    // Reversal appends an invalidation.
    await request(app)
      .post(`/api/v1/payments/${p.id}/reverse`)
      .set(await as('finance'))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Charged back' });
    const hist = data<{ version: number; status: string }[]>(
      await request(app)
        .get(`/api/v1/payments/${p.id}/settlements`)
        .set(await as('finance')),
    );
    expect(hist.map((h) => `${String(h.version)}:${h.status}`)).toEqual([
      '2:INVALIDATED',
      '1:RECONCILED',
    ]);
    // The database refuses a mismatched "reconciled" row even past the API.
    await expect(
      pool.query(
        `INSERT INTO billing.settlements (payment_id, version, status, settlement_date, currency, gross, fee, net, actor_id, request_id)
         VALUES ($1, 3, 'RECONCILED', '2026-11-22', 'INR', 1, 0, 1, $2, $3)`,
        [p.id, people.finance?.id, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
