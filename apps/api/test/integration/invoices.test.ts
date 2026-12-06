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
import { localDate } from '../../src/settings/repository.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/** IMP-14 draft API end to end: real PostgreSQL, real tokens, both engines (SR-04; AT-03/04/18). */

function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

interface Person {
  sub: string;
  email: string;
  role: 'ADMIN' | 'FINANCE' | 'STAFF' | 'VIEWER';
  id?: string;
}

const today = localDate(new Date(), 'Asia/Kolkata');
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

describe('invoice draft API (IMP-14)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const staff: Person = { sub: randomUUID(), email: 'staff@example.test', role: 'STAFF' };
  const viewer: Person = { sub: randomUUID(), email: 'viewer@example.test', role: 'VIEWER' };
  const ids = {
    client: '',
    foreignClient: '',
    archivedClient: '',
    service: '',
    intra: '',
    inter: '',
    registration: '',
  };

  const as = async (p: Person) => ({
    Authorization: `Bearer ${await issuer.mint({ sub: p.sub, email: p.email, aal: 'aal2', authAgeSeconds: 60 })}`,
  });
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed cast helper for response bodies
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  function expectError(res: request.Response, status: number, code: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(ErrorEnvelope.safeParse(res.body).success).toBe(true);
    const body = res.body as {
      error: { code: string; fields: { path: string; code: string }[]; latestRevision?: number };
    };
    expect(body.error.code).toBe(code);
    return body.error;
  }
  const create = async (body: object, key = randomUUID(), who = staff) =>
    request(app)
      .post('/api/v1/invoices')
      .set(await as(who))
      .set('Idempotency-Key', key)
      .send(body);

  interface Draft {
    id: string;
    revision: number;
    currency: string | null;
    dueDate: string | null;
    issueDate: string | null;
    placeOfSupply: string | null;
    mode: string | null;
    registrationId: string | null;
    lines: {
      id: string;
      description: string | null;
      unitPrice: string | null;
      quantity: string | null;
      taxProfileId: string | null;
      lineTotal: string | null;
      taxes: { code: string; amount: string }[];
    }[];
    totals: { total: string; taxTotal: string; taxable: string } | null;
    issues: { path: string; code: string }[];
    documentType: string | null;
    supplyType: string | null;
  }

  async function profile(key: string, components: [string, string][]): Promise<string> {
    const p = await pool.query<{ id: string }>(
      `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy)
       VALUES ($1, 1, 'IN_GST', 'TAXABLE', 'INVOICE', '2026-04-01', 'TEST ONLY', 'HALF_UP_COMPONENT') RETURNING id`,
      [key],
    );
    const id = p.rows[0]?.id ?? '';
    let n = 1;
    for (const [code, rate] of components)
      await pool.query(
        `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal) VALUES ($1, $2, $3, $4)`,
        [id, code, rate, n++],
      );
    return id;
  }

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp14-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    issuer = await createTestIssuer();
    for (const p of [staff, viewer]) {
      const r = await pool.query<{ id: string }>(
        `WITH u AS (INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, $3) RETURNING id),
              ur AS (INSERT INTO billing.user_roles (user_id, role_id) SELECT u.id, r.id FROM u, billing.roles r WHERE r.code = $4)
         SELECT id FROM u`,
        [p.sub, p.email, `Synthetic ${p.role}`, p.role],
      );
      p.id = r.rows[0]?.id ?? '';
    }
    const uid = staff.id ?? '';
    // Published company, one approved Maharashtra registration, TEST tax profiles.
    await pool.query(`INSERT INTO billing.company_settings DEFAULT VALUES`);
    const v = await pool.query<{ id: string }>(
      `INSERT INTO billing.company_versions (version, legal_name, address, country, created_by, status, published_at, published_by)
       VALUES (1, 'Synthetic Pvt Ltd', '{"line1":"1 Road","city":"Pune","stateCode":"27","country":"IN"}', 'IN', $1, 'DRAFT', NULL, NULL) RETURNING id`,
      [uid],
    );
    await pool.query(
      `UPDATE billing.company_versions SET status = 'PUBLISHED', published_at = now(), published_by = $2 WHERE id = $1`,
      [v.rows[0]?.id, uid],
    );
    await pool.query(`UPDATE billing.company_settings SET current_version_id = $1`, [
      v.rows[0]?.id,
    ]);
    const reg = await pool.query<{ id: string }>(
      `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from)
       VALUES ('MH', 'Maharashtra', 'IN_GST', '27AAPFU0939F1ZV', '27', 'IN', '2026-04-01') RETURNING id`,
    );
    ids.registration = reg.rows[0]?.id ?? '';
    await pool.query(
      `UPDATE billing.tax_registrations SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
      [ids.registration, uid],
    );
    ids.intra = await profile('TEST-GST-18-INTRA', [
      ['CGST', '9'],
      ['SGST', '9'],
    ]);
    ids.inter = await profile('TEST-GST-18-INTER', [['IGST', '18']]);
    for (const p of [ids.intra, ids.inter])
      await pool.query(
        `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
        [p, uid],
      );

    const client = async (name: string, country: string, currency: string, archived = false) => {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO billing.clients (name, country, tax_status, default_currency, default_terms_days, created_by, archived_at, archive_reason)
         VALUES ($1, $2, 'UNREGISTERED', $3, 30, $4, $5, $6) RETURNING id`,
        [name, country, currency, uid, archived ? new Date() : null, archived ? 'test' : null],
      );
      return r.rows[0]?.id ?? '';
    };
    ids.client = await client('Acme Synthetic', 'IN', 'INR');
    await pool.query(
      `INSERT INTO billing.client_addresses (client_id, kind, line1, city, state_code, country, is_default) VALUES ($1, 'BILLING', '1 Road', 'Pune', '27', 'IN', true)`,
      [ids.client],
    );
    ids.foreignClient = await client('Globex Synthetic', 'US', 'USD');
    ids.archivedClient = await client('Gone Synthetic', 'IN', 'INR', true);
    const s = await pool.query<{ id: string }>(
      `INSERT INTO billing.services (name, description, sac_hsn, unit, default_price, currency, created_by, tax_profile_id)
       VALUES ('Logo design', 'Brand mark design', '998391', 'SERVICE', 10000, 'INR', $1, $2) RETURNING id`,
      [uid, ids.intra],
    );
    ids.service = s.rows[0]?.id ?? '';

    const repo = createIdentityRepository(pool);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: 'imp14-cursor-secret-0123456789abcdef', // gitleaks:allow
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (i) => repo.loadPrincipal(i),
      mfaRoles: MFA_REQUIRED_ROLES,
      routes: (router, ctx) => {
        const invoiceRepo = createInvoiceRepository(pool);
        registerInvoiceRoutes(router, {
          repo: invoiceRepo,
          lifecycle: createInvoiceLifecycle(pool, invoiceRepo),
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

  it('saves an incomplete draft and lists what blocks submission (SR-04.3)', async () => {
    const res = await create({});
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const d = data<Draft>(res);
    expect(d).toMatchObject({
      revision: 1,
      issueDate: today,
      registrationId: ids.registration,
      totals: null,
    });
    expect(d.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining(['clientId', 'currency', 'lines', 'mode']),
    );
    expectError(
      await request(app)
        .post(`/api/v1/invoices/${d.id}/validate`)
        .set(await as(staff)),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('needs an Idempotency-Key, and a retry returns the same draft', async () => {
    const missing = expectError(
      await request(app)
        .post('/api/v1/invoices')
        .set(await as(staff))
        .send({}),
      422,
      'VALIDATION_FAILED',
    );
    expect(missing.fields[0]?.path).toBe('header.Idempotency-Key');
    const key = randomUUID();
    const a = data<Draft>(await create({ notes: 'retry me' }, key));
    const b = data<Draft>(await create({ notes: 'retry me' }, key));
    expect(b.id).toBe(a.id);
    expectError(await create({ notes: 'something else' }, key), 409, 'IDEMPOTENCY_MISMATCH');
  });

  let draftId = '';
  let revision = 0;

  it('copies client and service defaults and calculates on the server (10,000 + 18% = 11,800)', async () => {
    const res = await create({ clientId: ids.client, lines: [{ serviceId: ids.service }] });
    const d = data<Draft>(res);
    expect(d).toMatchObject({
      currency: 'INR',
      dueDate: addDays(today, 30),
      placeOfSupply: '27',
      mode: 'GST',
      supplyType: 'INTRA_STATE',
      documentType: 'TAX_INVOICE',
    });
    expect(d.lines[0]).toMatchObject({
      description: 'Brand mark design',
      unitPrice: '10000',
      quantity: '1',
      taxProfileId: ids.intra,
    });
    expect(d.lines[0]?.taxes).toEqual([
      { code: 'CGST', rate: '9', taxableBase: '10000.00', amount: '900.00' },
      { code: 'SGST', rate: '9', taxableBase: '10000.00', amount: '900.00' },
    ]);
    expect(d.totals).toMatchObject({ taxable: '10000.00', taxTotal: '1800.00', total: '11800.00' });
    expect(d.issues).toEqual([]);
    draftId = d.id;
    revision = d.revision;
    // Stored components match (no client-supplied tax).
    const stored = await pool.query<{ code: string; amount: string }>(
      `SELECT t.code, t.amount::text AS amount FROM billing.invoice_taxes t JOIN billing.invoice_items i ON i.id = t.invoice_item_id
        WHERE i.invoice_id = $1 ORDER BY t.ordinal`,
      [draftId],
    );
    expect(stored.rows).toEqual([
      { code: 'CGST', amount: '900.000000' },
      { code: 'SGST', amount: '900.000000' },
    ]);
  });

  it('autosaves with a revision check: a stale save is 409 (AT-18)', async () => {
    const current = data<Draft>(
      await request(app)
        .get(`/api/v1/invoices/${draftId}`)
        .set(await as(staff)),
    );
    const body = {
      clientId: ids.client,
      registrationId: ids.registration,
      mode: 'GST',
      currency: 'INR',
      issueDate: current.issueDate,
      dueDate: current.dueDate,
      placeOfSupply: '27',
      lines: [
        {
          id: current.lines[0]?.id,
          serviceId: ids.service,
          description: 'Brand mark design',
          quantity: '1',
          unitPrice: '10000',
          taxProfileId: ids.intra,
        },
        {
          description: 'Extra revisions',
          quantity: '2.5',
          unitPrice: '1999.99',
          taxProfileId: ids.intra,
          discount: { kind: 'PERCENT', value: '10' },
        },
      ],
      documentDiscount: { kind: 'AMOUNT', value: '0.01' },
    };
    const saved = await request(app)
      .put(`/api/v1/invoices/${draftId}`)
      .set(await as(staff))
      .send({ ...body, expectedRevision: revision });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const d = data<Draft>(saved);
    expect(d.revision).toBe(revision + 1);
    expect(d.lines[0]?.id).toBe(current.lines[0]?.id); // stable line id
    // 2.5 × 1999.99 = 4999.975 → 4999.98; −10% (499.9975 → 500.00) = 4499.98.
    expect(d.totals).toMatchObject({
      gross: '14999.98',
      lineDiscount: '500.00',
      documentDiscount: '0.01',
      taxable: '14499.97',
    });
    const stale = expectError(
      await request(app)
        .put(`/api/v1/invoices/${draftId}`)
        .set(await as(staff))
        .send({ ...body, expectedRevision: revision }),
      409,
      'REVISION_CONFLICT',
    );
    expect(stale.latestRevision).toBe(revision + 1);
    revision = d.revision;

    // A reload shows the same lines and server totals (AT-04).
    const reloaded = data<Draft>(
      await request(app)
        .get(`/api/v1/invoices/${draftId}`)
        .set(await as(viewer)),
    );
    expect(reloaded.totals).toEqual(d.totals);
    expect(reloaded.lines.map((l) => l.lineTotal)).toEqual(d.lines.map((l) => l.lineTotal));
  });

  it('reorders and removes lines, keeping ids', async () => {
    const d = data<Draft>(
      await request(app)
        .get(`/api/v1/invoices/${draftId}`)
        .set(await as(staff)),
    );
    const [first, second] = d.lines;
    const toInput = (l: Draft['lines'][number] | undefined) => ({
      id: l?.id,
      description: l?.description ?? '',
      quantity: l?.quantity ?? '1',
      unitPrice: l?.unitPrice ?? '0',
      taxProfileId: l?.taxProfileId ?? ids.intra,
    });
    const swapped = data<Draft>(
      await request(app)
        .put(`/api/v1/invoices/${draftId}`)
        .set(await as(staff))
        .send({
          clientId: ids.client,
          currency: 'INR',
          mode: 'GST',
          issueDate: d.issueDate,
          dueDate: d.dueDate,
          placeOfSupply: '27',
          registrationId: ids.registration,
          lines: [toInput(second), toInput(first)],
          expectedRevision: revision,
        }),
    );
    expect(swapped.lines.map((l) => l.id)).toEqual([second?.id, first?.id]);
    const removed = data<Draft>(
      await request(app)
        .put(`/api/v1/invoices/${draftId}`)
        .set(await as(staff))
        .send({
          clientId: ids.client,
          currency: 'INR',
          mode: 'GST',
          issueDate: d.issueDate,
          dueDate: d.dueDate,
          placeOfSupply: '27',
          registrationId: ids.registration,
          lines: [toInput(first)],
          expectedRevision: swapped.revision,
        }),
    );
    expect(removed.lines.map((l) => l.id)).toEqual([first?.id]);
    expect(removed.totals?.total).toBe('11800.00');
    revision = removed.revision;
  });

  it('submit validation passes a complete draft and rejects an invalid tax combination with paths', async () => {
    const ok = await request(app)
      .post(`/api/v1/invoices/${draftId}/validate`)
      .set(await as(staff));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(data<{ ready: boolean; supplyType: string }>(ok)).toMatchObject({
      ready: true,
      supplyType: 'INTRA_STATE',
    });

    // Karnataka place of supply with an intra-state (CGST + SGST) rule: wrong split.
    const d = data<Draft>(
      await request(app)
        .get(`/api/v1/invoices/${draftId}`)
        .set(await as(staff)),
    );
    const moved = data<Draft>(
      await request(app)
        .put(`/api/v1/invoices/${draftId}`)
        .set(await as(staff))
        .send({
          clientId: ids.client,
          currency: 'INR',
          mode: 'GST',
          issueDate: d.issueDate,
          dueDate: d.dueDate,
          placeOfSupply: '29',
          registrationId: ids.registration,
          lines: [
            {
              id: d.lines[0]?.id,
              description: 'Design',
              quantity: '1',
              unitPrice: '10000',
              taxProfileId: ids.intra,
            },
          ],
          expectedRevision: revision,
        }),
    );
    expect(moved.supplyType).toBe('INTER_STATE');
    const err = expectError(
      await request(app)
        .post(`/api/v1/invoices/${draftId}/validate`)
        .set(await as(staff)),
      422,
      'VALIDATION_FAILED',
    );
    expect(err.fields).toEqual([
      expect.objectContaining({ path: 'body.lines.0.taxProfileId', code: 'wrong_split' }),
    ]);
    revision = moved.revision;
  });

  it('previews unsaved content without storing anything', async () => {
    const before = await pool.query('SELECT count(*) FROM billing.invoices');
    const res = await request(app)
      .post('/api/v1/invoices/preview')
      .set(await as(staff))
      .send({
        currency: 'INR',
        lines: [{ quantity: '1', unitPrice: '10000', taxProfileId: ids.inter }],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(data<{ totals: { total: string } }>(res).totals.total).toBe('11800.00');
    expect((await pool.query('SELECT count(*) FROM billing.invoices')).rows).toEqual(before.rows);
  });

  it('refuses unusable references and bad numbers with field paths', async () => {
    const archived = expectError(
      await create({ clientId: ids.archivedClient }),
      422,
      'VALIDATION_FAILED',
    );
    expect(archived.fields).toEqual([
      expect.objectContaining({ path: 'body.clientId', code: 'archived' }),
    ]);
    const unknown = expectError(
      await create({ lines: [{ taxProfileId: randomUUID() }] }),
      422,
      'VALIDATION_FAILED',
    );
    expect(unknown.fields[0]?.path).toBe('body.lines.0.taxProfileId');
    const bad = expectError(
      await create({ lines: [{ quantity: '1e3' }] }),
      422,
      'VALIDATION_FAILED',
    );
    expect(bad.fields[0]?.path).toBe('body.lines.0.quantity');
    const dates = expectError(
      await create({ issueDate: '2026-12-10', dueDate: '2026-12-01' }),
      422,
      'VALIDATION_FAILED',
    );
    expect(dates.fields[0]?.path).toBe('body.dueDate');
  });

  it('flags a foreign client export that lacks export evidence, LUT and FX', async () => {
    const d = data<Draft>(
      await create({ clientId: ids.foreignClient, lines: [{ serviceId: ids.service }] }),
    );
    expect(d).toMatchObject({
      currency: 'USD',
      placeOfSupply: 'OUTSIDE_INDIA',
      mode: 'INTERNATIONAL',
    });
    expect(d.issues.map((i) => `${i.path}:${i.code}`)).toEqual(
      expect.arrayContaining([
        'lines.0.currency:currency_mismatch', // an INR service price on a USD invoice
        'exportEligibility:required',
        'lines.0.taxProfileId:domestic_in_export',
        'reportingRateId:required',
        'statutoryRateId:required',
      ]),
    );
  });

  it('offers editors only approved, usable choices (no full account numbers)', async () => {
    await pool.query(
      `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy)
       VALUES ('TEST-DRAFT-RULE', 1, 'IN_GST', 'EXEMPT', 'INVOICE', '2026-04-01', 'not approved', 'HALF_UP_COMPONENT')`,
    );
    const res = await request(app)
      .get('/api/v1/invoices/options')
      .set(await as(staff));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const o = data<{
      registrations: { id: string }[];
      taxRules: { key: string; summary: string }[];
    }>(res);
    expect(o.registrations.map((r) => r.id)).toEqual([ids.registration]);
    expect(o.taxRules.map((r) => r.key)).toEqual(['TEST-GST-18-INTER', 'TEST-GST-18-INTRA']);
    expect(o.taxRules.find((r) => r.key === 'TEST-GST-18-INTRA')?.summary).toBe(
      'CGST 9% + SGST 9%',
    );
    expectError(
      await request(app)
        .get('/api/v1/invoices/options')
        .set(await as(viewer)),
      403,
      'FORBIDDEN',
    );
  });

  it('viewers read and list; only editors create; only submitters validate', async () => {
    expectError(await create({}, randomUUID(), viewer), 403, 'FORBIDDEN');
    expectError(
      await request(app)
        .post(`/api/v1/invoices/${draftId}/validate`)
        .set(await as(viewer)),
      403,
      'FORBIDDEN',
    );
    const list = await request(app)
      .get('/api/v1/invoices?limit=2')
      .set(await as(viewer));
    expect(list.status).toBe(200);
    const body = list.body as {
      data: { id: string; total: string | null }[];
      nextCursor: string | null;
    };
    expect(body.data).toHaveLength(2);
    expect(body.nextCursor).not.toBeNull();
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const r: request.Response = await request(app)
        .get(
          `/api/v1/invoices?limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
        )
        .set(await as(viewer));
      const page = r.body as { data: { id: string }[]; nextCursor: string | null };
      for (const x of page.data) seen.add(x.id);
      cursor = page.nextCursor;
    } while (cursor !== null);
    const count = Number(
      (await pool.query<{ n: string }>('SELECT count(*) AS n FROM billing.invoices')).rows[0]?.n,
    );
    expect(seen.size).toBe(count);
  });
});
