import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { createRuntimePool } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { createLogger } from '@billing/shared';
import { ErrorEnvelope, MFA_REQUIRED_ROLES, Report } from '@billing/validation';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { z } from 'zod';
import { createApp } from '../../src/app.js';
import { createIdentityRepository } from '../../src/identity/repository.js';
import { createSupabaseTokenVerifier } from '../../src/identity/token-verifier.js';
import { registerApiRoutes } from '../../src/routes.js';
import { financialYearOf, localDate } from '../../src/settings/repository.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/**
 * IMP-34 M05b reports and exports (SR-16.1–2; AT-20/22/24): "as-of balances reconcile to
 * the ledger; export equals report and contains no unauthorized data; formulas escaped".
 * Real PostgreSQL, synthetic data only.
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
type ReportDto = z.output<typeof Report>;
const today = localDate(new Date(), 'Asia/Kolkata');
const fy = financialYearOf(today);
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/** Reads one file out of a zip (test-only; enough for the writer's own output). */
function unzipEntry(buf: Buffer, name: string): string {
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const entry = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const start = at + 30 + nameLen + extra;
    if (entry === name) return inflateRawSync(buf.subarray(start, start + size)).toString('utf8');
    at = start + size;
  }
  throw new Error(`no ${name} in zip`);
}
/** RFC 4180 parser (test-only). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (quoted) {
      if (ch === '"' && s.charAt(i + 1) === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') continue;
    else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  return rows;
}

describe('reports and exports M05b (IMP-34)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, Person> = {};
  const ids = { client: '', client2: '', reg: '', eReg: '', profile: '' };
  const inv = { a: '', b: '', c: '', due: '' };
  const EVIL = '=HYPERLINK("http://evil.example","x"), Ltd';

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
  const report = async (who: string, type: string, query: Record<string, string> = {}) =>
    request(app)
      .get(`/api/v1/reports/${type}`)
      .query(query)
      .set(await as(who));
  const view = async (type: string, query: Record<string, string> = {}): Promise<ReportDto> => {
    const res = await report('finance', type, query);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return Report.parse(data<unknown>(res));
  };
  const exportFile = async (who: string, type: string, body: object) =>
    request(app)
      .post(`/api/v1/reports/${type}/export`)
      .set(await as(who))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const json = String(res.headers['content-type']).includes('json');
          cb(null, json ? (JSON.parse(buf.toString('utf8')) as unknown) : buf);
        });
      })
      .send(body);
  const total = (r: ReportDto, key: string, currency = 'INR') =>
    r.totals.find((t) => t.currency === currency)?.[key];

  async function issuedInvoice(clientId: string): Promise<{ id: string; item: string }> {
    const d = await post('staff', '/invoices', {
      clientId,
      registrationId: ids.reg,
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
    const item = await pool.query<{ id: string }>(
      'SELECT id FROM billing.invoice_items WHERE invoice_id = $1',
      [id],
    );
    return { id, item: item.rows[0]?.id ?? '' };
  }
  async function payment(clientId: string, amount: string, allocations: object[]) {
    const res = await post('finance', '/payments', {
      clientId,
      amount,
      currency: 'INR',
      paymentDate: today,
      method: 'BANK',
      reference: `UTR${String(Math.floor(Math.random() * 1e9))}`,
      allocations,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return data<{ id: string }>(res).id;
  }

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp34-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    issuer = await createTestIssuer();
    for (const [key, role] of [
      ['staff', 'STAFF'],
      ['finance', 'ADMIN'],
      ['accountant', 'FINANCE'],
      ['finance2', 'ADMIN'],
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
      cursorSecret: 'imp34-cursor-secret-0123456789abcdef', // gitleaks:allow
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

  beforeAll(async () => {
    ids.client2 =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ($1, 'IN', 'UNREGISTERED', 'INR', $2) RETURNING id`,
          [EVIL, people.admin?.id],
        )
      ).rows[0]?.id ?? '';
    await pool.query(
      `INSERT INTO billing.client_addresses (client_id, kind, line1, city, state_code, country, is_default) VALUES ($1, 'BILLING', '1 Road', 'Pune', '27', 'IN', true)`,
      [ids.client2],
    );
    // Acme: A (11,800) part-paid 5,000; B (11,800) with a 2,950 credit; 500 unapplied.
    // Evil: C (11,800) paid 1,000 then reversed.
    const a = await issuedInvoice(ids.client);
    const b = await issuedInvoice(ids.client);
    const c = await issuedInvoice(ids.client2);
    inv.a = a.id;
    inv.b = b.id;
    inv.c = c.id;
    await payment(ids.client, '5000', [{ invoiceId: a.id, amount: '5000' }]);
    await payment(ids.client, '500', []);
    const p2 = await payment(ids.client2, '1000', [{ invoiceId: c.id, amount: '1000' }]);
    const rev = await post('finance', `/payments/${p2}/reverse`, { reason: 'Bounced cheque' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    const cn = await post('finance', '/credit-notes', {
      invoiceId: b.id,
      reason: 'Service partly not delivered',
      lines: [{ invoiceItemId: b.item, quantity: '1' }],
    });
    expect(cn.status, JSON.stringify(cn.body)).toBe(201);
    const cnv = data<{ id: string; revision: number }>(cn);
    const ap = await post(
      'finance2',
      `/credit-notes/${cnv.id}/approve`,
      { expectedRevision: cnv.revision },
      null,
    );
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    const iss = await post('admin', `/credit-notes/${cnv.id}/issue`, {
      expectedRevision: data<{ revision: number }>(ap).revision,
    });
    expect(iss.status, JSON.stringify(iss.body)).toBe(200);
    inv.due =
      (
        await pool.query<{ d: string }>(
          `SELECT coalesce(due_date, issue_date)::text AS d FROM billing.invoices WHERE id = $1`,
          [a.id],
        )
      ).rows[0]?.d ?? '';
  });

  it('AT-20: aging as of the cutoff reconciles to the ledger and moves through buckets', async () => {
    const r = await view('aging');
    expect(r.asOf).toBe(today);
    expect(r.rows.map((x) => [x.client, x.balance])).toEqual(
      [
        [EVIL, '11800.00'],
        ['Acme Synthetic', '6800.00'],
        ['Acme Synthetic', '8850.00'],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0])) || 0),
    );
    expect(total(r, 'balance')).toBe('27450.00');
    // Reconciles with the live balance view.
    const ledger = await pool.query<{ v: string }>(
      `SELECT sum(balance)::text AS v FROM billing.invoice_balances WHERE state = 'ISSUED' AND balance > 0`,
    );
    expect(Number(total(r, 'balance'))).toBe(Number(ledger.rows[0]?.v));
    expect(r.rowCount).toBe(3);
    // Drill-down: each aging row links to its invoice; exports never carry the id.
    expect(r.links?.kind).toBe('invoice');
    expect([...(r.links?.ids ?? [])].sort()).toEqual([inv.a, inv.b, inv.c].sort());
    expect(r.rows.every((x) => !('link_id' in x))).toBe(true);
    expect(r.truncated).toBe(false);

    // Before anything was issued there is nothing outstanding.
    expect((await view('aging', { asOf: addDays(today, -1) })).rows).toEqual([]);
    // Bucket edges: due on the cutoff is not due; +1 day → 1–30; +45 → 31–60; +91 → over 90.
    expect(total(await view('aging', { asOf: inv.due }), 'not_due')).toBe('27450.00');
    expect(total(await view('aging', { asOf: addDays(inv.due, 1) }), 'd1_30')).toBe('27450.00');
    const later = await view('aging', { asOf: addDays(inv.due, 45) });
    expect(total(later, 'd31_60')).toBe('27450.00');
    expect(later.rows[0]?.days_overdue).toBe('45');
    expect(total(await view('aging', { asOf: addDays(inv.due, 91) }), 'd90_plus')).toBe('27450.00');
    // Filters narrow rows and totals together.
    const acme = await view('aging', { clientId: ids.client });
    expect(acme.rows).toHaveLength(2);
    expect(total(acme, 'balance')).toBe('15650.00');
    expect((await view('aging', { currency: 'USD' })).totals).toEqual([]);
  });

  it('AT-20/24: billed, collected, tax, service and currency reports follow the definitions', async () => {
    const s = await view('billing-summary', { from: today, to: today });
    expect(s.totals).toEqual([
      {
        client: null,
        currency: 'INR',
        gross_billed: '35400.00',
        credit_notes: '2950.00',
        net_billed: '32450.00',
        pre_tax_sales: '27500.00',
        tax: '4950.00',
        cash_received: '6500.00',
        reversals: '1000.00',
        net_cash: '5500.00',
        unapplied: '500.00',
        cohort_net_billed: '32450.00',
        cohort_collected: '5000.00',
        collection_rate: '15.41',
      },
    ]);
    // Per-client rows add up to the totals.
    const sum = (k: string) => s.rows.reduce((n, r) => n + Number(r[k]), 0);
    expect(sum('net_billed')).toBe(32450);
    expect(sum('net_cash')).toBe(5500);
    // A period before any activity: zero rows, N/A rate.
    expect(
      (await view('billing-summary', { from: addDays(today, -30), to: addDays(today, -1) })).rows,
    ).toEqual([]);

    const t = await view('tax-summary', { from: today, to: today });
    expect(t.rows).toEqual([
      {
        currency: 'INR',
        document: 'INVOICE',
        code: 'CGST',
        rate: '9',
        documents: '3',
        taxable_base: '30000.00',
        tax_amount: '2700.00',
      },
      {
        currency: 'INR',
        document: 'INVOICE',
        code: 'SGST',
        rate: '9',
        documents: '3',
        taxable_base: '30000.00',
        tax_amount: '2700.00',
      },
      {
        currency: 'INR',
        document: 'CREDIT_NOTE',
        code: 'CGST',
        rate: '9',
        documents: '1',
        taxable_base: '-2500.00',
        tax_amount: '-225.00',
      },
      {
        currency: 'INR',
        document: 'CREDIT_NOTE',
        code: 'SGST',
        rate: '9',
        documents: '1',
        taxable_base: '-2500.00',
        tax_amount: '-225.00',
      },
    ]);
    // Net tax equals the billed-and-collected tax.
    expect(total(t, 'tax_amount')).toBe('4950.00');

    const sv = await view('service-analysis', { from: today, to: today });
    expect(sv.rows).toEqual([
      expect.objectContaining({
        service: 'Other (no catalogue service)',
        invoices: '3',
        quantity: '12',
        billed: '35400.00',
        credited: '2950.00',
        net: '32450.00',
      }),
    ]);

    const fx = await view('currency-analysis', { from: today, to: today });
    expect(fx.rows).toEqual([
      {
        currency: 'INR',
        invoices: '3',
        net_billed: '32450.00',
        net_cash: '5500.00',
        reporting_currency: 'INR',
        net_billed_reporting: '32450.00',
        net_cash_reporting: '5500.00',
        missing_rates: '0',
      },
    ]);
  });

  it('client statement: opening, entries, running balance, closing = owed less unapplied', async () => {
    expectError(await report('finance', 'client-statement'), 422, 'VALIDATION_FAILED', 'required');
    expectError(
      await report('finance', 'client-statement', { clientId: randomUUID() }),
      404,
      'NOT_FOUND',
    );
    const st = await view('client-statement', { clientId: ids.client, from: today, to: today });
    expect(st.rows.map((r) => r.entry).sort()).toEqual(
      ['Credit note', 'Invoice', 'Invoice', 'Payment', 'Payment'].sort(),
    );
    expect(total(st, 'debit')).toBe('23600.00');
    expect(total(st, 'credit')).toBe('8450.00');
    expect(total(st, 'balance')).toBe('15150.00'); // aging 15,650 − 500 unapplied
    expect(st.rows.at(-1)?.balance).toBe('15150.00');
    // Seen from tomorrow, today's entries are the opening balance.
    const next = await view('client-statement', {
      clientId: ids.client,
      from: addDays(today, 1),
      to: addDays(today, 1),
    });
    expect(next.rows).toEqual([
      expect.objectContaining({ entry: 'Opening balance', balance: '15150.00' }),
    ]);
    expect(total(next, 'balance')).toBe('15150.00');
  });

  it('AT-20/22: CSV and XLSX equal the report, escape formulas and are audited', async () => {
    const r = await view('aging', { asOf: addDays(inv.due, 45) });
    const csv = await exportFile('finance', 'aging', { format: 'csv', asOf: addDays(inv.due, 45) });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['cache-control']).toBe('no-store');
    const body = csv.body as Buffer;
    const rows = parseCsv(body.toString('utf8'));
    expect(rows[0]).toEqual(['Row', ...r.columns.map((c) => c.label)]);
    const keys = r.columns.map((c) => c.key);
    const unescape = (v: string) => (v.startsWith("'") ? v.slice(1) : v);
    const expected = [
      ...r.rows.map((x) => ['DETAIL', ...keys.map((k) => x[k] ?? '')]),
      ...r.totals.map((x) => ['TOTAL', ...keys.map((k) => x[k] ?? '')]),
    ];
    expect(rows.slice(1).map((row) => row.map(unescape))).toEqual(expected);
    // The formula-looking client name is neutralised; negative/decimal numbers are not.
    expect(body.toString('utf8')).toContain(`"'=HYPERLINK(""http://evil.example"",""x""), Ltd"`);
    expect(rows.slice(1).some((row) => row.includes('27450.00'))).toBe(true);

    const xlsx = await exportFile('admin', 'aging', { format: 'xlsx', asOf: addDays(inv.due, 45) });
    expect(xlsx.status).toBe(200);
    const zipped = xlsx.body as Buffer;
    expect(zipped.subarray(0, 2).toString()).toBe('PK');
    const sheet = unzipEntry(zipped, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<v>27450.00</v>'); // numeric cell
    expect(sheet).toContain("'=HYPERLINK(&quot;http://evil.example&quot;");
    expect(sheet).not.toMatch(/<f>/);
    expect(unzipEntry(zipped, 'xl/worksheets/sheet2.xml')).toContain(addDays(inv.due, 45));
    expect(unzipEntry(zipped, 'xl/workbook.xml')).toContain('Receivables aging');

    const audits = await pool.query<{
      summary: { report: string; format: string; rows: number; sha256: string };
    }>(
      `SELECT summary FROM billing.audit_logs WHERE action = 'report.exported' ORDER BY event_at, id`,
    );
    expect(audits.rows.map((a) => [a.summary.format, a.summary.rows])).toEqual([
      ['csv', 3],
      ['xlsx', 3],
    ]);
    expect(audits.rows[0]?.summary.sha256).toBe(csv.headers['x-content-sha256']);

    expectError(await exportFile('finance', 'aging', { format: 'pdf' }), 422, 'VALIDATION_FAILED');
    expectError(
      await exportFile('finance', 'billing-summary', {
        format: 'csv',
        from: today,
        to: addDays(today, -1),
      }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('AT-20: no unauthorised data; staff and viewers only see what their role allows', async () => {
    // Viewer: report.read but not payment.read or report.export.
    expect((await report('viewer', 'aging')).status).toBe(200);
    expect((await report('viewer', 'tax-summary')).status).toBe(200);
    expectError(await report('viewer', 'billing-summary'), 403, 'FORBIDDEN');
    expectError(
      await report('viewer', 'client-statement', { clientId: ids.client }),
      403,
      'FORBIDDEN',
    );
    expectError(await exportFile('viewer', 'aging', { format: 'csv' }), 403, 'FORBIDDEN');
    // Staff: no report.read at all.
    expectError(await report('staff', 'aging'), 403, 'FORBIDDEN');
    expectError(await exportFile('staff', 'tax-summary', { format: 'csv' }), 403, 'FORBIDDEN');
    // Unauthenticated.
    expect((await request(app).get('/api/v1/reports/aging')).status).toBe(401);
    // Unknown report and unknown filters are rejected, not ignored.
    expect((await report('finance', 'everything')).status).toBeGreaterThanOrEqual(400);
    expect((await report('finance', 'aging', { sql: '1' })).status).toBe(422);
    const failed = await pool.query(
      `SELECT 1 FROM billing.audit_logs WHERE action = 'report.exported' AND actor_id = $1`,
      [people.viewer?.id],
    );
    expect(failed.rowCount).toBe(0);
  });
});
