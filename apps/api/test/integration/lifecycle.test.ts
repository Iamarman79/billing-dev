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
import { registerFileRoute, signDownload } from '../../src/invoices/documents.js';
import { registerApiRoutes } from '../../src/routes.js';
import { createLocalObjectStore } from '@billing/shared/server';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { financialYearOf, localDate } from '../../src/settings/repository.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/** TX-01 lifecycle end to end (IMP-17; SR-06; AT-09/10): real PostgreSQL and tokens. */

function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

interface Person {
  sub: string;
  email: string;
  role: 'ADMIN' | 'FINANCE' | 'STAFF' | 'VIEWER';
  id: string;
}
interface Invoice {
  id: string;
  state: string;
  revision: number;
  number: string | null;
  totals: { total: string } | null;
  submittedBy: { id: string } | null;
  history: {
    fromState: string | null;
    toState: string;
    reason: string | null;
    actor: string | null;
  }[];
  pdf: { status: string } | null;
  registration: { status: string } | null;
}

const today = localDate(new Date(), 'Asia/Kolkata');
const fy = financialYearOf(today);

describe('invoice lifecycle TX-01 (IMP-17)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, Person> = {};
  const ids = { client: '', registration: '', eRegistration: '', profile: '', sequence: '' };

  const as = async (p: Person | undefined) => {
    if (p === undefined) throw new Error('no such person');
    return {
      Authorization: `Bearer ${await issuer.mint({ sub: p.sub, email: p.email, aal: 'aal2', authAgeSeconds: 60 })}`,
    };
  };
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed cast helper for response bodies
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;
  function expectError(res: request.Response, status: number, code: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(ErrorEnvelope.safeParse(res.body).success).toBe(true);
    const body = res.body as {
      error: { code: string; message: string; fields: { path: string; code: string }[] };
    };
    expect(body.error.code).toBe(code);
    return body.error;
  }
  const act = async (who: string, id: string, action: string, body: object, key?: string) => {
    const req = request(app)
      .post(`/api/v1/invoices/${id}/${action}`)
      .set(await as(people[who]));
    return (key === undefined ? req : req.set('Idempotency-Key', key)).send(body);
  };
  const get = async (id: string) =>
    data<Invoice>(
      await request(app)
        .get(`/api/v1/invoices/${id}`)
        .set(await as(people.viewer)),
    );

  /** The draft fields of an invoice response, for a whole-draft save. */
  const pickDraft = (inv: Invoice) => {
    const src = inv as unknown as Record<string, unknown>;
    const keys = ['issueDate', 'dueDate', 'currency', 'mode', 'placeOfSupply'];
    return Object.fromEntries(
      keys.filter((k) => src[k] !== null && src[k] !== undefined).map((k) => [k, src[k]]),
    );
  };

  /** A complete draft created by `maker`. */
  async function draft(maker = 'staff', registration = ids.registration): Promise<Invoice> {
    const res = await request(app)
      .post('/api/v1/invoices')
      .set(await as(people[maker]))
      .set('Idempotency-Key', randomUUID())
      .send({
        clientId: ids.client,
        registrationId: registration,
        lines: [
          { description: 'Design', quantity: '1', unitPrice: '10000', taxProfileId: ids.profile },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return data<Invoice>(res);
  }
  /** Draft → submitted by staff → approved by finance. */
  async function approved(registration = ids.registration): Promise<Invoice> {
    const d = await draft('staff', registration);
    expect((await act('staff', d.id, 'submit', { expectedRevision: d.revision })).status).toBe(200);
    const a = await act('finance', d.id, 'approve', { expectedRevision: d.revision });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    return data<Invoice>(a);
  }

  const SECRET = 'imp19-download-secret-0123456789abcdef'; // gitleaks:allow
  let objectDir = '';

  beforeAll(async () => {
    objectDir = await mkdtemp(path.join(tmpdir(), 'billing-api-objects-'));
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp17-test',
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
      const email = `${key}@example.test`;
      const r = await pool.query<{ id: string }>(
        `WITH u AS (INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, $3) RETURNING id),
              ur AS (INSERT INTO billing.user_roles (user_id, role_id) SELECT u.id, r.id FROM u, billing.roles r WHERE r.code = $4)
         SELECT id FROM u`,
        [sub, email, `Synthetic ${key}`, role],
      );
      people[key] = { sub, email, role, id: r.rows[0]?.id ?? '' };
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
    const reg = async (key: string, gstin: string, state: string, einvoicing: boolean) => {
      const r = await pool.query<{ id: string }>(
        `INSERT INTO billing.tax_registrations (registration_key, label, jurisdiction, tax_id, state_code, country, valid_from, einvoicing_required)
         VALUES ($1, $1, 'IN_GST', $2, $3, 'IN', '2026-04-01', $4) RETURNING id`,
        [key, gstin, state, einvoicing],
      );
      const id = r.rows[0]?.id ?? '';
      await pool.query(
        `UPDATE billing.tax_registrations SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
        [id, uid],
      );
      await pool.query(
        `INSERT INTO billing.invoice_sequences (registration_id, document_type, financial_year, prefix, padding) VALUES ($1, 'INVOICE', $2, $3, 4)`,
        [id, fy, `INV/${fy.slice(2)}/`],
      );
      return id;
    };
    ids.registration = await reg('MH', '27AAPFU0939F1ZV', '27', false);
    ids.eRegistration = await reg('MH-E', '27AAPFU0939F2ZU', '27', true);
    ids.sequence =
      (
        await pool.query<{ id: string }>(
          'SELECT id FROM billing.invoice_sequences WHERE registration_id = $1',
          [ids.registration],
        )
      ).rows[0]?.id ?? '';
    const p = await pool.query<{ id: string }>(
      `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy)
       VALUES ('TEST-GST-18-INTRA', 1, 'IN_GST', 'TAXABLE', 'INVOICE', '2026-04-01', 'TEST ONLY', 'HALF_UP_COMPONENT') RETURNING id`,
    );
    ids.profile = p.rows[0]?.id ?? '';
    await pool.query(
      `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal) VALUES ($1, 'CGST', 9, 1), ($1, 'SGST', 9, 2)`,
      [ids.profile],
    );
    await pool.query(
      `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
      [ids.profile, uid],
    );
    const c = await pool.query<{ id: string }>(
      `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ('Acme Synthetic', 'IN', 'UNREGISTERED', 'INR', $1) RETURNING id`,
      [uid],
    );
    ids.client = c.rows[0]?.id ?? '';
    await pool.query(
      `INSERT INTO billing.client_addresses (client_id, kind, line1, city, state_code, country, is_default) VALUES ($1, 'BILLING', '1 Road', 'Pune', '27', 'IN', true)`,
      [ids.client],
    );

    const identity = createIdentityRepository(pool);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: SECRET, // documents sign download links with the cursor secret, as in production
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (i) => identity.loadPrincipal(i),
      mfaRoles: MFA_REQUIRED_ROLES,
      publicRoutes: (router) => {
        registerFileRoute(router, {
          pool,
          store: createLocalObjectStore(objectDir),
          secret: SECRET,
        });
      },
      // The production wiring (IMP-24): the same modules server.ts mounts.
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
    await rm(objectDir, { recursive: true, force: true });
  });

  describe('submit and review', () => {
    it('submits only complete drafts, then freezes them', async () => {
      const empty = data<Invoice>(
        await request(app)
          .post('/api/v1/invoices')
          .set(await as(people.staff))
          .set('Idempotency-Key', randomUUID())
          .send({}),
      );
      const err = expectError(
        await act('staff', empty.id, 'submit', { expectedRevision: empty.revision }),
        422,
        'VALIDATION_FAILED',
      );
      expect(err.fields.map((f) => f.path)).toEqual(
        expect.arrayContaining(['body.clientId', 'body.lines']),
      );

      const d = await draft();
      const s = data<Invoice>(await act('staff', d.id, 'submit', { expectedRevision: d.revision }));
      expect(s).toMatchObject({ state: 'PENDING_APPROVAL', submittedBy: { id: people.staff?.id } });
      const edit = await request(app)
        .put(`/api/v1/invoices/${d.id}`)
        .set(await as(people.staff))
        .send({ clientId: ids.client, lines: [], expectedRevision: d.revision });
      expectError(edit, 422, 'VALIDATION_FAILED');
    });

    it("only administrators approve; an administrator's own invoice is approved on submit (M02c)", async () => {
      const d = await draft('staff');
      await act('staff', d.id, 'submit', { expectedRevision: d.revision });
      for (const who of ['staff', 'accountant'] as const)
        expectError(
          await act(who, d.id, 'approve', { expectedRevision: d.revision }),
          403,
          'FORBIDDEN',
        );
      expect(
        (await act('finance2', d.id, 'approve', { expectedRevision: d.revision })).status,
      ).toBe(200); // finance2 is an administrator
      const own = await draft('admin');
      const submitted = await act('admin', own.id, 'submit', { expectedRevision: own.revision });
      expect(submitted.status).toBe(200);
      expect((submitted.body as { data: { state: string } }).data.state).toBe('APPROVED');
      const history = await pool.query<{ action: string; actor_id: string }>(
        `SELECT action, actor_id FROM billing.invoice_approvals WHERE invoice_id = $1 ORDER BY created_at`,
        [own.id],
      );
      expect(history.rows.map((r) => r.action)).toEqual(['SUBMIT', 'APPROVE']);
    });

    it('only administrators delete never-issued invoices; deleted ones leave the list (M02c)', async () => {
      const d = await draft('staff');
      expectError(
        await act('accountant', d.id, 'discard', {
          expectedRevision: d.revision,
          reason: 'Duplicate',
        }),
        403,
        'FORBIDDEN',
      );
      const gone = await act('admin', d.id, 'discard', {
        expectedRevision: d.revision,
        reason: 'Duplicate',
      });
      expect((gone.body as { data: { state: string } }).data.state).toBe('DISCARDED');
      expectError(
        await act('admin', d.id, 'discard', { expectedRevision: d.revision, reason: 'Again' }),
        422,
        'VALIDATION_FAILED',
      );
      const list = await request(app)
        .get('/api/v1/invoices')
        .set(await as(people.admin));
      expect((list.body as { data: { id: string }[] }).data.map((i) => i.id)).not.toContain(d.id);
    });

    it('returns need a reason and go back to draft; stale approvals fail (AT-09)', async () => {
      const d = await draft();
      await act('staff', d.id, 'submit', { expectedRevision: d.revision });
      expectError(
        await act('finance', d.id, 'return', { expectedRevision: d.revision }),
        422,
        'VALIDATION_FAILED',
      );
      const back = data<Invoice>(
        await act('finance', d.id, 'return', {
          expectedRevision: d.revision,
          reason: 'Wrong quantity',
        }),
      );
      expect(back.state).toBe('DRAFT');
      expect(back.history.at(-1)).toMatchObject({
        fromState: 'PENDING_APPROVAL',
        toState: 'DRAFT',
        reason: 'Wrong quantity',
      });
      // Edit (revision 2) and resubmit; an approval for the old revision is stale.
      const edited = data<Invoice>(
        await request(app)
          .put(`/api/v1/invoices/${d.id}`)
          .set(await as(people.staff))
          .send({
            ...pickDraft(back),
            clientId: ids.client,
            registrationId: ids.registration,
            lines: [
              {
                description: 'Design',
                quantity: '2',
                unitPrice: '10000',
                taxProfileId: ids.profile,
              },
            ],
            expectedRevision: d.revision,
          }),
      );
      await act('staff', d.id, 'submit', { expectedRevision: edited.revision });
      expectError(
        await act('finance', d.id, 'approve', { expectedRevision: d.revision }),
        409,
        'REVISION_CONFLICT',
      );
      expect(
        (await act('finance', d.id, 'approve', { expectedRevision: edited.revision })).status,
      ).toBe(200);
    });

    it('reopening revokes the approval and needs a new revision to approve again', async () => {
      const a = await approved();
      const reopened = data<Invoice>(
        await act('finance', a.id, 'reopen', {
          expectedRevision: a.revision,
          reason: 'Client asked for a change',
        }),
      );
      expect(reopened).toMatchObject({ state: 'DRAFT', revision: a.revision + 1 });
      expectError(
        await act('admin', a.id, 'issue', { expectedRevision: reopened.revision }, randomUUID()),
        422,
        'VALIDATION_FAILED',
      );
    });
  });

  describe('issue (TX-01)', () => {
    let issuedId = '';

    it('reserves the next number, freezes a snapshot and queues the PDF, atomically', async () => {
      const a = await approved();
      expectError(
        await act('admin', a.id, 'issue', { expectedRevision: a.revision }),
        422,
        'VALIDATION_FAILED',
      ); // needs a key
      const key = randomUUID();
      const res = await act('admin', a.id, 'issue', { expectedRevision: a.revision }, key);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const inv = data<Invoice>(res);
      expect(inv).toMatchObject({
        state: 'ISSUED',
        number: `INV/${fy.slice(2)}/0001`,
        totals: { total: '11800.00' },
        pdf: { status: 'QUEUED' },
      });
      issuedId = a.id;
      const snap = await pool.query<{
        total: string;
        payload: { document: { number: string }; recipient: { name: string } };
      }>('SELECT total::text, payload FROM billing.invoice_snapshots WHERE invoice_id = $1', [
        a.id,
      ]);
      expect(snap.rows[0]?.total).toBe('11800.000000');
      expect(snap.rows[0]?.payload.document.number).toBe(inv.number);
      expect(snap.rows[0]?.payload.recipient.name).toBe('Acme Synthetic');
      const jobs = await pool.query<{ type: string }>(
        `SELECT type FROM billing.jobs WHERE payload->>'invoiceId' = $1`,
        [a.id],
      );
      expect(jobs.rows).toEqual([{ type: 'invoice.pdf' }]);
      // Replaying the same request returns the same invoice and number.
      const replay = data<Invoice>(
        await act('admin', a.id, 'issue', { expectedRevision: a.revision }, key),
      );
      expect(replay.number).toBe(inv.number);
    });

    it('issued invoices are frozen and cannot be issued twice', async () => {
      const inv = await get(issuedId);
      const again = data<Invoice>(
        await act('admin', issuedId, 'issue', { expectedRevision: inv.revision }, randomUUID()),
      );
      expect(again.number).toBe(inv.number); // one record
      expectError(
        await request(app)
          .put(`/api/v1/invoices/${issuedId}`)
          .set(await as(people.staff))
          .send({ lines: [], expectedRevision: inv.revision }),
        422,
        'VALIDATION_FAILED',
      );
      const seq = await pool.query<{ next_value: string }>(
        'SELECT next_value::text FROM billing.invoice_sequences WHERE id = $1',
        [ids.sequence],
      );
      expect(seq.rows[0]?.next_value).toBe('2');
    });

    it('concurrent issue of one invoice returns one record (AT-10)', async () => {
      const a = await approved();
      const results = await Promise.all(
        Array.from({ length: 8 }, async () =>
          act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
        ),
      );
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
      expect(new Set(results.map((r) => data<Invoice>(r).number)).size).toBe(1);
      const n = await pool.query('SELECT 1 FROM billing.document_numbers WHERE invoice_id = $1', [
        a.id,
      ]);
      expect(n.rowCount).toBe(1);
    });

    it('concurrent issue of different invoices never reuses a number', async () => {
      const invoices = await Promise.all(Array.from({ length: 5 }, () => approved()));
      const results = await Promise.all(
        invoices.map(async (a) =>
          act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
        ),
      );
      const numbers = results.map((r) => data<Invoice>(r).number);
      expect(new Set(numbers).size).toBe(5);
      const ordinals = numbers.map((n) => Number(n?.split('/').pop())).sort((x, y) => x - y);
      expect(ordinals).toEqual([...ordinals].map((_, i) => (ordinals[0] ?? 0) + i)); // consecutive, no gaps
    });

    it('refuses to issue when an approved rule is no longer valid', async () => {
      const p = await pool.query<{ id: string }>(
        `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type, effective_from, reason, rounding_policy)
         VALUES ('TEST-SHORT-LIVED', 1, 'IN_GST', 'TAXABLE', 'INVOICE', '2026-04-01', 'TEST ONLY', 'HALF_UP_COMPONENT') RETURNING id`,
      );
      const pid = p.rows[0]?.id ?? '';
      await pool.query(
        `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal) VALUES ($1, 'CGST', 9, 1), ($1, 'SGST', 9, 2)`,
        [pid],
      );
      await pool.query(
        `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`,
        [pid, people.admin?.id],
      );
      const d = data<Invoice>(
        await request(app)
          .post('/api/v1/invoices')
          .set(await as(people.staff))
          .set('Idempotency-Key', randomUUID())
          .send({
            clientId: ids.client,
            registrationId: ids.registration,
            lines: [{ description: 'X', quantity: '1', unitPrice: '1', taxProfileId: pid }],
          }),
      );
      await act('staff', d.id, 'submit', { expectedRevision: d.revision });
      await act('finance', d.id, 'approve', { expectedRevision: d.revision });
      await pool.query(`UPDATE billing.tax_profiles SET status = 'RETIRED' WHERE id = $1`, [pid]);
      const err = expectError(
        await act('admin', d.id, 'issue', { expectedRevision: d.revision }, randomUUID()),
        422,
        'VALIDATION_FAILED',
      );
      expect(err.fields[0]).toMatchObject({
        path: 'body.lines.0.taxProfileId',
        code: 'not_approved',
      });
    });

    it('with e-invoicing, holds the number as reserved and queues IRP registration, not the PDF', async () => {
      const a = await approved(ids.eRegistration);
      const inv = data<Invoice>(
        await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
      );
      expect(inv).toMatchObject({
        state: 'STATUTORY_PENDING',
        pdf: null,
        registration: { status: 'PENDING' },
      });
      const n = await pool.query<{ state: string }>(
        'SELECT state FROM billing.document_numbers WHERE invoice_id = $1',
        [a.id],
      );
      expect(n.rows[0]?.state).toBe('RESERVED');
      const jobs = await pool.query<{ type: string }>(
        `SELECT type FROM billing.jobs WHERE payload->>'invoiceId' = $1`,
        [a.id],
      );
      expect(jobs.rows).toEqual([{ type: 'irp.register' }]);
      expectError(
        await act(
          'admin',
          a.id,
          'cancel',
          { expectedRevision: a.revision, reason: 'Duplicate' },
          randomUUID(),
        ),
        422,
        'VALIDATION_FAILED',
      );
    });

    it('only Finance or Admin can issue', async () => {
      const a = await approved();
      expectError(
        await act('staff', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
        403,
        'FORBIDDEN',
      );
      expectError(
        await act('viewer', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
        403,
        'FORBIDDEN',
      );
    });
  });

  describe('cancel (pending finance rule D02: 24 hours)', () => {
    it('cancels within the window; the number is void and never reused', async () => {
      const a = await approved();
      const issued = data<Invoice>(
        await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
      );
      const c = data<Invoice>(
        await act(
          'finance',
          a.id,
          'cancel',
          { expectedRevision: issued.revision, reason: 'Issued to the wrong client' },
          randomUUID(),
        ),
      );
      expect(c.state).toBe('CANCELLED');
      expect(c.number).toBe(issued.number); // still shown
      const n = await pool.query<{ state: string }>(
        'SELECT state FROM billing.document_numbers WHERE invoice_id = $1',
        [a.id],
      );
      expect(n.rows[0]?.state).toBe('VOID');
      const next = await approved();
      const nextIssued = data<Invoice>(
        await act('admin', next.id, 'issue', { expectedRevision: next.revision }, randomUUID()),
      );
      expect(nextIssued.number).not.toBe(issued.number);
    });

    it('refuses after the window: use a credit note', async () => {
      const a = await approved();
      const issued = data<Invoice>(
        await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
      );
      await pool.query(
        `UPDATE billing.invoices SET issued_at = now() - interval '25 hours' WHERE id = $1`,
        [a.id],
      );
      const err = expectError(
        await act(
          'finance',
          a.id,
          'cancel',
          { expectedRevision: issued.revision, reason: 'Too late' },
          randomUUID(),
        ),
        422,
        'VALIDATION_FAILED',
      );
      expect(err.fields[0]?.code).toBe('cancellation_window');
    });
  });

  it('job review: Finance sees queued work and can requeue only jobs held for review (IMP-18)', async () => {
    const a = await approved(ids.eRegistration);
    await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID());
    const jobs = data<{ id: string; type: string; status: string; invoiceId: string }[]>(
      await request(app)
        .get('/api/v1/jobs?status=QUEUED')
        .set(await as(people.finance)),
    );
    const job = jobs.find((j) => j.invoiceId === a.id);
    expect(job).toMatchObject({ type: 'irp.register', status: 'QUEUED' });
    expectError(
      await request(app)
        .get('/api/v1/jobs')
        .set(await as(people.staff)),
      403,
      'FORBIDDEN',
    );
    expectError(
      await request(app)
        .post(`/api/v1/jobs/${job?.id ?? ''}/retry`)
        .set(await as(people.finance)),
      422,
      'VALIDATION_FAILED',
    );
    // Simulate the worker holding it for review, then requeue.
    const worker = await db.connect('worker');
    try {
      await worker.query(
        `UPDATE billing.jobs SET status = 'REVIEW', last_error_code = 'IRP_TIMEOUT' WHERE id = $1`,
        [job?.id],
      );
    } finally {
      await worker.end();
    }
    const retried = data<{ status: string; lastErrorCode: string }>(
      await request(app)
        .post(`/api/v1/jobs/${job?.id ?? ''}/retry`)
        .set(await as(people.finance)),
    );
    expect(retried).toMatchObject({ status: 'QUEUED', lastErrorCode: 'IRP_TIMEOUT' });
    const audit = await pool.query(
      `SELECT 1 FROM billing.audit_logs WHERE action = 'job.requeued' AND entity_id = $1`,
      [job?.id],
    );
    expect(audit.rowCount).toBe(1);
  });

  describe('documents (IMP-19)', () => {
    it('downloads a ready PDF only through a short-lived signed link', async () => {
      const a = await approved();
      await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID());
      const docs = data<{ id: string; status: string }[]>(
        await request(app)
          .get(`/api/v1/invoices/${a.id}/documents`)
          .set(await as(people.viewer)),
      );
      expect(docs).toEqual([expect.objectContaining({ status: 'QUEUED' })]);
      const docId = docs[0]?.id ?? '';
      expectError(
        await request(app)
          .post(`/api/v1/documents/${docId}/link`)
          .set(await as(people.viewer)),
        422,
        'VALIDATION_FAILED',
      ); // not ready

      // The worker stores the file and marks it READY (IMP-19 worker tests cover rendering).
      const bytes = Buffer.from('%PDF-1.7 synthetic test document');
      const key = `invoices/${a.id}/invoice-1.pdf`;
      await createLocalObjectStore(objectDir).putOnce(key, bytes);
      const worker = await db.connect('worker');
      try {
        const tpl = await worker.query<{ id: string }>(
          `INSERT INTO billing.template_versions (template_key, version, asset_manifest, content_hash, renderer_version) VALUES ('t', 1, '[]', $1, 'test') RETURNING id`,
          ['e'.repeat(64)],
        );
        await worker.query(
          `UPDATE billing.documents SET status = 'READY', object_key = $2, sha256 = $3, mime = 'application/pdf', size_bytes = $4, ready_at = now(), template_version_id = $5 WHERE id = $1`,
          [
            docId,
            key,
            createHash('sha256').update(bytes).digest('hex'),
            bytes.byteLength,
            tpl.rows[0]?.id,
          ],
        );
      } finally {
        await worker.end();
      }
      const link = data<{ url: string; expiresAt: string }>(
        await request(app)
          .post(`/api/v1/documents/${docId}/link`)
          .set(await as(people.viewer)),
      );
      expect(new Date(link.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(300_000);
      const file = await request(app).get(link.url); // no Authorization header: the link is the proof
      expect(file.status).toBe(200);
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(file.headers['cache-control']).toBe('no-store');
      expect(file.headers['content-disposition']).toMatch(
        /^attachment; filename="INV-\d{2}-\d{2}-\d{4}\.pdf"$/,
      );
      expect(Buffer.from(file.body as Buffer).equals(bytes)).toBe(true);
      // Expired, tampered and unknown links reveal nothing.
      const expired = signDownload(docId, Date.now() - 1000, SECRET);
      expectError(await request(app).get(`/api/v1/files/${expired}`), 404, 'NOT_FOUND');
      expectError(await request(app).get(`${link.url.slice(0, -3)}abc`), 404, 'NOT_FOUND');
      expectError(
        await request(app).get(
          `/api/v1/files/${signDownload(docId, Date.now() + 60_000, 'another-secret-0123456789abcdef')}`,
        ),
        404,
        'NOT_FOUND',
      );
      const audit = await pool.query(
        `SELECT 1 FROM billing.audit_logs WHERE action = 'document.download_link' AND entity_id = $1`,
        [docId],
      );
      expect(audit.rowCount).toBe(1);
      // A ready PDF is never regenerated over.
      expectError(
        await request(app)
          .post(`/api/v1/invoices/${a.id}/documents/regenerate`)
          .set(await as(people.finance)),
        422,
        'VALIDATION_FAILED',
      );
    });

    it('regenerates a failed PDF as a new generation, same invoice and number', async () => {
      const a = await approved();
      const issued = data<Invoice>(
        await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
      );
      const worker = await db.connect('worker');
      try {
        await worker.query(
          `UPDATE billing.documents SET status = 'FAILED', error_code = 'RENDER_FAILED' WHERE invoice_id = $1`,
          [a.id],
        );
      } finally {
        await worker.end();
      }
      expectError(
        await request(app)
          .post(`/api/v1/invoices/${a.id}/documents/regenerate`)
          .set(await as(people.staff)),
        403,
        'FORBIDDEN',
      );
      const res = await request(app)
        .post(`/api/v1/invoices/${a.id}/documents/regenerate`)
        .set(await as(people.finance));
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(data<{ generation: number }>(res).generation).toBe(2);
      const after = await get(a.id);
      expect(after).toMatchObject({
        number: issued.number,
        state: 'ISSUED',
        pdf: { status: 'QUEUED', generation: 2 },
      });
      const jobs = await pool.query<{ job_key: string }>(
        `SELECT job_key FROM billing.jobs WHERE payload->>'invoiceId' = $1 ORDER BY job_key`,
        [a.id],
      );
      expect(jobs.rows.map((j) => j.job_key)).toEqual([
        `invoice.pdf:${a.id}:1`,
        `invoice.pdf:${a.id}:2`,
      ]);
    });
  });

  describe('invoice template branding', () => {
    const svg = (x: string) => `data:image/svg+xml;base64,${Buffer.from(x).toString('base64')}`;
    const PNG = svg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0f766e"/></svg>',
    );
    const body = (over: object = {}) => ({
      accentColor: '#0F766E',
      logoDataUrl: PNG,
      footerText: 'Thank you',
      showSacHsn: true,
      showTaxSummary: false,
      showBank: true,
      ...over,
    });

    it('starts from defaults; admins save versions; bad logos are refused', async () => {
      const d = data<{ version: number | null; accentColor: string }>(
        await request(app)
          .get('/api/v1/settings/branding')
          .set(await as(people.admin)),
      );
      expect(d).toMatchObject({ version: null, accentColor: '#1d4ed8' });
      expectError(
        await request(app)
          .put('/api/v1/settings/branding')
          .set(await as(people.accountant))
          .send(body()),
        403,
        'FORBIDDEN',
      );
      const fake = svg('not really an image');
      const err = expectError(
        await request(app)
          .put('/api/v1/settings/branding')
          .set(await as(people.admin))
          .send(body({ logoDataUrl: fake })),
        422,
        'VALIDATION_FAILED',
      );
      expect(err.fields[0]?.path).toBe('body.logoDataUrl');
      expectError(
        await request(app)
          .put('/api/v1/settings/branding')
          .set(await as(people.admin))
          .send(
            body({
              logoDataUrl: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('base64')}`,
            }),
          ),
        422,
        'VALIDATION_FAILED',
      );
      for (const unsafe of [
        '<svg><script>alert(1)</script></svg>',
        '<svg onload="alert(1)"></svg>',
        '<svg><image href="https://evil.example/x.png"/></svg>',
        '<svg><foreignObject><div>x</div></foreignObject></svg>',
        '<svg><animate attributeName="x"/></svg>',
        '<svg><rect style="fill:url(https://evil.example/a)"/></svg>',
      ])
        expectError(
          await request(app)
            .put('/api/v1/settings/branding')
            .set(await as(people.admin))
            .send(body({ logoDataUrl: svg(unsafe) })),
          422,
          'VALIDATION_FAILED',
        );
      const savedRes = await request(app)
        .put('/api/v1/settings/branding')
        .set(await as(people.admin))
        .send(body());
      expect(savedRes.status, JSON.stringify(savedRes.body)).toBe(200);
      const saved = data<{ version: number; accentColor: string; logoDataUrl: string }>(savedRes);
      expect(saved).toMatchObject({ version: 1, accentColor: '#0f766e', logoDataUrl: PNG });
      const preview = data<{ html: string; templateVersion: number }>(
        await request(app)
          .post('/api/v1/settings/branding/preview')
          .set(await as(people.admin))
          .send(body({ accentColor: '#aa0000' })),
      );
      expect(preview.html).toContain('--accent: #aa0000');
      expect(preview.html).not.toMatch(/https?:\/\//);
    });

    it('freezes the branding version into each issued invoice', async () => {
      const a = await approved();
      await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID());
      await request(app)
        .put('/api/v1/settings/branding')
        .set(await as(people.admin))
        .send(body({ accentColor: '#222222' }));
      const snap = await pool.query<{ branding: string }>(
        `SELECT payload->>'brandingVersionId' AS branding FROM billing.invoice_snapshots WHERE invoice_id = $1`,
        [a.id],
      );
      const v = await pool.query<{ version: number }>(
        'SELECT version FROM billing.branding_versions WHERE id = $1',
        [snap.rows[0]?.branding],
      );
      expect(v.rows[0]?.version).toBe(1); // not the newer version 2
    });

    it('admins upload, preview and activate their own template; issuing freezes it', async () => {
      const HTML =
        '<html><body><h1>{{invoice.number}}</h1>{{#each lines}}<p>{{title}} {{amount}}</p>{{/each}}<p>{{totals.total}}</p></body></html>';
      const SVG =
        '<svg xmlns="http://www.w3.org/2000/svg"><text>{{lines.1.amount}}</text><text>{{totals.total}}</text></svg>';
      const post = async (path: string, payload: object, who = people.admin) =>
        request(app)
          .post(`/api/v1/settings/templates${path}`)
          .set(await as(who))
          .send(payload);
      expectError(
        await post('', { name: 'Mine', format: 'HTML', source: HTML }, people.accountant),
        403,
        'FORBIDDEN',
      );
      const bad = expectError(
        await post('/preview', {
          format: 'HTML',
          source: `${HTML}<script>x</script>{{client.secret}}`,
        }),
        422,
        'VALIDATION_FAILED',
      );
      expect((bad.fields as unknown as { message: string }[]).map((f) => f.message)).toEqual(
        expect.arrayContaining(['Not allowed: scripts.', 'Unknown placeholder {{client.secret}}.']),
      );
      const preview = data<{ html: string }>(
        await post('/preview', { format: 'HTML', source: HTML }),
      );
      expect(preview.html).toContain('PREVIEW');
      expect(preview.html).not.toContain('{{');

      const up = await post('', { name: 'Company design', format: 'HTML', source: HTML });
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const list = data<{ activeId: string | null; templates: { id: string; version: number }[] }>(
        up,
      );
      expect(list.activeId).toBeNull(); // uploading alone changes nothing
      const html = list.templates[0];
      expect(html?.version).toBe(1);
      const act1 = data<{ activeId: string }>(await post('/activate', { templateId: html?.id }));
      expect(act1.activeId).toBe(html?.id);

      const a = await approved();
      await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID());
      const snap = await pool.query<{ t: string | null }>(
        `SELECT payload->>'customTemplateId' AS t FROM billing.invoice_snapshots WHERE invoice_id = $1`,
        [a.id],
      );
      expect(snap.rows[0]?.t).toBe(html?.id);

      // An SVG with one line slot refuses an invoice with more lines, before issuing.
      const svgList = data<{ templates: { id: string; lineSlots: number | null }[] }>(
        await post('', { name: 'One slot', format: 'SVG', source: SVG }),
      );
      expect(svgList.templates[0]?.lineSlots).toBe(1);
      await post('/activate', { templateId: svgList.templates[0]?.id });
      const two = await request(app)
        .post('/api/v1/invoices')
        .set(await as(people.staff))
        .set('Idempotency-Key', randomUUID())
        .send({
          clientId: ids.client,
          registrationId: ids.registration,
          lines: [1, 2].map((n) => ({
            description: `Part ${String(n)}`,
            quantity: '1',
            unitPrice: '100',
            taxProfileId: ids.profile,
          })),
        });
      const b = data<Invoice>(two);
      await act('staff', b.id, 'submit', { expectedRevision: b.revision });
      const ok = data<Invoice>(
        await act('finance', b.id, 'approve', { expectedRevision: b.revision }),
      );
      const refused = expectError(
        await act('admin', b.id, 'issue', { expectedRevision: ok.revision }, randomUUID()),
        422,
        'VALIDATION_FAILED',
      );
      expect(refused.message).toMatch(/room for 1 lines/);
      expect((await get(b.id)).state).toBe('APPROVED');
      await post('/activate', { templateId: null });
      const audits = await pool.query<{ action: string }>(
        `SELECT action FROM billing.audit_logs WHERE action LIKE 'settings.template_%' ORDER BY event_at`,
      );
      expect(audits.rows.map((r) => r.action)).toEqual([
        'settings.template_uploaded',
        'settings.template_activated',
        'settings.template_uploaded',
        'settings.template_activated',
        'settings.template_activated',
      ]);
      await expect(pool.query('DELETE FROM billing.custom_templates')).rejects.toThrow();
    });
  });

  it('keeps an append-only history and audit trail', async () => {
    const a = await approved();
    await act('admin', a.id, 'issue', { expectedRevision: a.revision }, randomUUID());
    const inv = await get(a.id);
    expect(inv.history.map((h) => `${h.fromState ?? ''}>${h.toState}`)).toEqual([
      'DRAFT>PENDING_APPROVAL',
      'PENDING_APPROVAL>APPROVED',
      'APPROVED>ISSUED',
    ]);
    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM billing.audit_logs WHERE entity_id = $1 ORDER BY event_at`,
      [a.id],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      'invoice.draft_created',
      'invoice.submitted',
      'invoice.approved',
      'invoice.issued',
    ]);
  });

  it('P0 journey: draft → approval → issue → part and full payment → reversal → dashboard (IMP-24)', async () => {
    type Money = { paid: string; balance: string; collection: string };
    type Dash = {
      currencies: { currency: string; billed: string; collected: string; outstanding: string }[];
    };
    const dashboard = async () =>
      data<Dash>(
        await request(app)
          .get('/api/v1/dashboard')
          .set(await as(people.viewer)),
      ).currencies.find((c) => c.currency === 'INR');
    const cents = (v: string | undefined) => BigInt((v ?? '0').replace('.', ''));
    const before = await dashboard();

    const a = await approved();
    const issued = data<Invoice>(
      await act('finance2', a.id, 'issue', { expectedRevision: a.revision }, randomUUID()),
    );
    expect(issued).toMatchObject({ state: 'ISSUED', totals: { total: '11800.00' } });
    const pay = async (amount: string, reference: string) => {
      const res = await request(app)
        .post('/api/v1/payments')
        .set(await as(people.finance))
        .set('Idempotency-Key', randomUUID())
        .send({
          clientId: ids.client,
          amount,
          currency: 'INR',
          paymentDate: today,
          method: 'BANK',
          reference,
          allocations: [{ invoiceId: a.id, amount }],
        });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return data<{ id: string }>(res);
    };
    await pay('5000', 'P0-NEFT-1');
    expect(await get(a.id)).toMatchObject<Partial<Money>>({
      paid: '5000.00',
      balance: '6800.00',
      collection: 'PARTIALLY_PAID',
    });
    const second = await pay('6800', 'P0-NEFT-2');
    expect(await get(a.id)).toMatchObject<Partial<Money>>({ balance: '0.00', collection: 'PAID' });
    // Overpaying a fully paid invoice is refused.
    expectError(
      await request(app)
        .post('/api/v1/payments')
        .set(await as(people.finance))
        .set('Idempotency-Key', randomUUID())
        .send({
          clientId: ids.client,
          amount: '1',
          currency: 'INR',
          paymentDate: today,
          method: 'BANK',
          reference: 'P0-NEFT-3',
          allocations: [{ invoiceId: a.id, amount: '1' }],
        }),
      422,
      'VALIDATION_FAILED',
    );
    const rev = await request(app)
      .post(`/api/v1/payments/${second.id}/reverse`)
      .set(await as(people.finance))
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Bounced cheque', effectiveDate: today });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(await get(a.id)).toMatchObject<Partial<Money>>({
      balance: '6800.00',
      collection: 'PARTIALLY_PAID',
    });

    // The dashboard moved by exactly this invoice: billed +11,800, collected +5,000.
    const after = await dashboard();
    expect(cents(after?.billed) - cents(before?.billed)).toBe(1180000n);
    expect(cents(after?.collected) - cents(before?.collected)).toBe(500000n);
    expect(cents(after?.outstanding)).toBe(cents(after?.billed) - cents(after?.collected));

    // Every step left an audit record.
    const audits = await pool.query<{ action: string }>(
      `SELECT DISTINCT action FROM billing.audit_logs
        WHERE entity_id = $1 OR entity_id IN (SELECT id FROM billing.payments WHERE reference LIKE 'P0-NEFT-%')`,
      [a.id],
    );
    expect(audits.rows.map((r) => r.action).sort()).toEqual(
      expect.arrayContaining([
        'invoice.approved',
        'invoice.issued',
        'payment.recorded',
        'payment.reversed',
      ]),
    );
  });
});
