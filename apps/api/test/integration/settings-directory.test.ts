import { randomBytes, randomUUID } from 'node:crypto';
import { createRuntimePool } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { createLogger } from '@billing/shared';
import { ErrorEnvelope, MFA_REQUIRED_ROLES } from '@billing/validation';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDirectoryRepository } from '../../src/directory/repository.js';
import { registerDirectoryRoutes } from '../../src/directory/routes.js';
import { createIdentityRepository } from '../../src/identity/repository.js';
import { createSupabaseTokenVerifier } from '../../src/identity/token-verifier.js';
import { type FieldCipher, createFieldCipher } from '../../src/lib/field-cipher.js';
import {
  createSettingsRepository,
  financialYearOf,
  localDate,
} from '../../src/settings/repository.js';
import { registerSettingsRoutes } from '../../src/settings/routes.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/** IMP-08/09 end-to-end: real API + PostgreSQL (billing_api) + real tokens. SR-02, SR-03; AT-02/03/21/22. */

function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

interface Person {
  sub: string;
  email: string;
  role: 'ADMIN' | 'FINANCE' | 'STAFF' | 'VIEWER';
}

const GSTIN = '27AAPFU0939F1ZV';

describe('settings and directory API (IMP-08/09)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let cipher: FieldCipher;
  let app: ReturnType<typeof createApp>;
  let noCipherApp: ReturnType<typeof createApp>;
  const logLines: string[] = [];
  const admin: Person = { sub: randomUUID(), email: 'admin@example.test', role: 'ADMIN' };
  const staff: Person = { sub: randomUUID(), email: 'staff@example.test', role: 'STAFF' };
  const viewer: Person = { sub: randomUUID(), email: 'viewer@example.test', role: 'VIEWER' };

  async function as(p: Person, authAgeSeconds = 60) {
    const token = await issuer.mint({ sub: p.sub, email: p.email, aal: 'aal2', authAgeSeconds });
    return { Authorization: `Bearer ${token}` };
  }

  function expectError(res: request.Response, status: number, code: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(ErrorEnvelope.safeParse(res.body).success).toBe(true);
    expect((res.body as { error: { code: string } }).error.code).toBe(code);
    return res.body as {
      error: { fields: { path: string; code: string; message: string }[]; latestRevision?: number };
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed cast helper for response bodies
  const data = <T>(res: request.Response): T => (res.body as { data: T }).data;

  function buildApp(withCipher: boolean) {
    const repo = createIdentityRepository(pool);
    return createApp({
      version: 'test',
      logger: createLogger({
        service: 'api',
        sink: (line) => {
          logLines.push(typeof line === 'string' ? line : JSON.stringify(line));
        },
      }),
      cursorSecret: 'imp08-cursor-secret-0123456789abcdef', // gitleaks:allow
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (i) => repo.loadPrincipal(i),
      mfaRoles: MFA_REQUIRED_ROLES,
      routes: (router, ctx) => {
        registerSettingsRoutes(router, {
          repo: createSettingsRepository(pool, withCipher ? cipher : undefined),
          logger: ctx.logger,
        });
        registerDirectoryRoutes(router, {
          repo: createDirectoryRepository(pool),
          logger: ctx.logger,
          cursorSecret: ctx.cursorSecret,
        });
      },
    });
  }

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp08-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    issuer = await createTestIssuer();
    cipher = createFieldCipher(randomBytes(32).toString('base64'));
    for (const p of [admin, staff, viewer]) {
      await pool.query(
        `WITH u AS (INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, $3) RETURNING id)
         INSERT INTO billing.user_roles (user_id, role_id) SELECT u.id, r.id FROM u, billing.roles r WHERE r.code = $4`,
        [p.sub, p.email, `Synthetic ${p.role}`, p.role],
      );
    }
    app = buildApp(true);
    noCipherApp = buildApp(false);
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  describe('company settings (SR-02.1; AT-02)', () => {
    const draft = {
      legalName: 'Synthetic Billing Pvt Ltd',
      address: {
        line1: '1 Synthetic Road',
        city: 'Pune',
        stateCode: '27',
        postcode: '411001',
        country: 'IN',
      },
      country: 'IN',
      email: 'accounts@example.test',
    };

    it('is admin-only, and changes need a recent sign-in', async () => {
      expectError(
        await request(app)
          .get('/api/v1/settings/company')
          .set(await as(staff)),
        403,
        'FORBIDDEN',
      );
      expectError(
        await request(app)
          .get('/api/v1/settings/company')
          .set(await as(viewer)),
        403,
        'FORBIDDEN',
      );
      expectError(
        await request(app)
          .put('/api/v1/settings/company/draft')
          .set(await as(admin, 61 * 60))
          .send(draft),
        403,
        'REAUTHENTICATION_REQUIRED',
      );
    });

    it('validates the draft with field paths', async () => {
      const body = expectError(
        await request(app)
          .put('/api/v1/settings/company/draft')
          .set(await as(admin))
          .send({ ...draft, address: { city: 'Pune', country: 'IN' } }),
        422,
        'VALIDATION_FAILED',
      );
      expect(body.error.fields.map((f) => f.path)).toContain('body.address.line1');
    });

    it('publishes immutable versions; later edits affect only future documents', async () => {
      const saved = await request(app)
        .put('/api/v1/settings/company/draft')
        .set(await as(admin))
        .send(draft);
      expect(data<{ current: unknown; draft: { version: number } }>(saved)).toMatchObject({
        current: null,
        draft: { version: 1 },
      });
      const published = await request(app)
        .post('/api/v1/settings/company/draft/publish')
        .set(await as(admin));
      const v1 = data<{ current: { id: string; version: number; legalName: string }; draft: null }>(
        published,
      );
      expect(v1).toMatchObject({
        current: { version: 1, legalName: draft.legalName },
        draft: null,
      });

      await request(app)
        .put('/api/v1/settings/company/draft')
        .set(await as(admin))
        .send({ ...draft, legalName: 'Synthetic Renamed Pvt Ltd' });
      const pending = data<{
        current: { version: number; legalName: string };
        draft: { version: number };
      }>(
        await request(app)
          .get('/api/v1/settings/company')
          .set(await as(admin)),
      );
      expect(pending.current).toMatchObject({ version: 1, legalName: draft.legalName }); // unchanged until published
      expect(pending.draft.version).toBe(2);
      await request(app)
        .post('/api/v1/settings/company/draft/publish')
        .set(await as(admin));
      const old = await pool.query<{ legal_name: string; status: string }>(
        'SELECT legal_name, status FROM billing.company_versions WHERE id = $1',
        [v1.current.id],
      );
      expect(old.rows[0]).toEqual({ legal_name: draft.legalName, status: 'PUBLISHED' }); // history intact
      expectError(
        await request(app)
          .post('/api/v1/settings/company/draft/publish')
          .set(await as(admin)),
        422,
        'VALIDATION_FAILED',
      );
    });
  });

  describe('readiness, registrations and numbering', () => {
    let registrationId = '';
    let regRevision = 0;

    it('blocks issuing until a registration and an invoice sequence exist', async () => {
      const r = data<{ ready: boolean; blockers: { code: string }[] }>(
        await request(app)
          .get('/api/v1/settings/readiness')
          .set(await as(admin)),
      );
      expect(r.ready).toBe(false);
      expect(r.blockers.map((b) => b.code)).toEqual(['no_approved_registration']); // company already published
      expectError(
        await request(app)
          .get('/api/v1/settings/readiness')
          .set(await as(staff)),
        403,
        'FORBIDDEN',
      );
    });

    it('rejects a mistyped GSTIN with a helpful message', async () => {
      const body = expectError(
        await request(app)
          .post('/api/v1/settings/registrations')
          .set(await as(admin))
          .send({
            registrationKey: 'MH-MAIN',
            label: 'Maharashtra',
            jurisdiction: 'IN_GST',
            taxId: '27AAPFU0939F1ZW',
            stateCode: '27',
            country: 'IN',
            validFrom: '2026-04-01',
          }),
        422,
        'VALIDATION_FAILED',
      );
      expect(body.error.fields[0]?.message).toMatch(/typo/);
    });

    it('creates a draft registration and approves it once', async () => {
      const created = await request(app)
        .post('/api/v1/settings/registrations')
        .set(await as(admin))
        .send({
          registrationKey: 'mh-main',
          label: 'Maharashtra',
          jurisdiction: 'IN_GST',
          taxId: GSTIN.toLowerCase(),
          stateCode: '27',
          country: 'IN',
          validFrom: '2026-04-01',
        });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const reg = data<{
        id: string;
        status: string;
        revision: number;
        taxId: string;
        registrationKey: string;
      }>(created);
      expect(reg).toMatchObject({ status: 'DRAFT', taxId: GSTIN, registrationKey: 'MH-MAIN' });
      expectError(
        await request(app)
          .post(`/api/v1/settings/registrations/${reg.id}/approve`)
          .set(await as(admin))
          .send({ expectedRevision: 99 }),
        409,
        'REVISION_CONFLICT',
      );
      const approved = data<{ status: string; revision: number }>(
        await request(app)
          .post(`/api/v1/settings/registrations/${reg.id}/approve`)
          .set(await as(admin))
          .send({ expectedRevision: reg.revision }),
      );
      expect(approved.status).toBe('APPROVED');
      expectError(
        await request(app)
          .post(`/api/v1/settings/registrations/${reg.id}/approve`)
          .set(await as(admin))
          .send({ expectedRevision: approved.revision }),
        422,
        'VALIDATION_FAILED',
      );
      registrationId = reg.id;
      regRevision = approved.revision;
    });

    it('enforces GST number limits and never lets numbers move backwards', async () => {
      const fy = financialYearOf(localDate(new Date(), 'Asia/Kolkata'));
      const tooLong = expectError(
        await request(app)
          .post('/api/v1/settings/sequences')
          .set(await as(admin))
          .send({
            registrationId,
            documentType: 'INVOICE',
            financialYear: fy,
            prefix: 'INVOICE/LONG/',
            padding: 4,
          }),
        422,
        'VALIDATION_FAILED',
      );
      expect(tooLong.error.fields[0]?.message).toMatch(/at most 16/);
      const created = await request(app)
        .post('/api/v1/settings/sequences')
        .set(await as(admin))
        .send({
          registrationId,
          documentType: 'INVOICE',
          financialYear: fy,
          prefix: 'INV/',
          padding: 4,
          nextValue: 5,
        });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const seq = data<{ id: string; nextNumber: string; revision: number }>(created);
      expect(seq.nextNumber).toBe('INV/0005');
      const back = expectError(
        await request(app)
          .patch(`/api/v1/settings/sequences/${seq.id}`)
          .set(await as(admin))
          .send({ nextValue: 4, expectedRevision: seq.revision }),
        422,
        'VALIDATION_FAILED',
      );
      expect(back.error.fields[0]?.code).toBe('no_reuse');
      const r = data<{ ready: boolean }>(
        await request(app)
          .get('/api/v1/settings/readiness')
          .set(await as(admin)),
      );
      expect(r.ready).toBe(true);
    });

    it('retiring the registration makes issuing unready again', async () => {
      const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const retired = await request(app)
        .post(`/api/v1/settings/registrations/${registrationId}/retire`)
        .set(await as(admin))
        .send({ expectedRevision: regRevision, validTo: yesterday });
      expect(retired.status, JSON.stringify(retired.body)).toBe(200);
      expect(data<{ status: string; validTo: string }>(retired)).toMatchObject({
        status: 'RETIRED',
        validTo: yesterday,
      });
      const r = data<{ ready: boolean; blockers: { code: string }[] }>(
        await request(app)
          .get('/api/v1/settings/readiness')
          .set(await as(admin)),
      );
      expect(r.blockers.map((b) => b.code)).toContain('no_approved_registration');
    });
  });

  describe('bank accounts (encrypted; masked only)', () => {
    it('never returns, audits or stores the account number in clear', async () => {
      const res = await request(app)
        .post('/api/v1/settings/bank-accounts')
        .set(await as(admin))
        .send({
          label: 'Main',
          holder: 'Synthetic Billing Pvt Ltd',
          bankName: 'Test Bank',
          accountNumber: '123456789012',
          ifsc: 'TEST0001234',
          currency: 'INR',
        });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(JSON.stringify(res.body)).not.toContain('123456789012');
      expect(data<{ maskedAccount: string }>(res).maskedAccount).toBe('XXXX9012');
      const stored = await pool.query<{ account_ciphertext: string }>(
        'SELECT account_ciphertext FROM billing.bank_accounts',
      );
      const ciphertext = stored.rows[0]?.account_ciphertext ?? '';
      expect(ciphertext).not.toContain('123456789012');
      expect(cipher.decrypt(ciphertext)).toBe('123456789012');
      const auditRows = await pool.query<{ summary: unknown }>(
        `SELECT summary FROM billing.audit_logs WHERE action = 'settings.bank_account_added'`,
      );
      expect(JSON.stringify(auditRows.rows)).not.toContain('123456789012');
    });

    it('is unavailable when no encryption key is configured', async () => {
      const res = await request(noCipherApp)
        .post('/api/v1/settings/bank-accounts')
        .set(await as(admin))
        .send({
          label: 'X',
          holder: 'Y',
          bankName: 'Z',
          accountNumber: '123456',
          ifsc: 'TEST0001234',
          currency: 'INR',
        });
      expectError(res, 503, 'UNAVAILABLE');
    });
  });

  describe('currencies', () => {
    it('cannot disable the base currency; disabled currencies leave pickers', async () => {
      expectError(
        await request(app)
          .patch('/api/v1/settings/currencies/INR')
          .set(await as(admin))
          .send({ enabled: false }),
        422,
        'VALIDATION_FAILED',
      );
      expect(
        (
          await request(app)
            .patch('/api/v1/settings/currencies/JPY')
            .set(await as(admin))
            .send({ enabled: false })
        ).status,
      ).toBe(200);
      const list = data<{ code: string }[]>(
        await request(app)
          .get('/api/v1/currencies')
          .set(await as(viewer)),
      );
      expect(list.map((c) => c.code)).not.toContain('JPY');
      expect(list.map((c) => c.code)).toContain('INR');
    });
  });

  describe('clients (SR-03; AT-03)', () => {
    const client = {
      name: 'Acme Synthetic',
      country: 'IN',
      taxStatus: 'UNREGISTERED',
      defaultCurrency: 'INR',
      defaultTermsDays: 15,
    };
    let clientId = '';
    let revision = 0;

    it('viewers read; staff create; duplicate names only warn', async () => {
      expectError(
        await request(app)
          .post('/api/v1/clients')
          .set(await as(viewer))
          .send(client),
        403,
        'FORBIDDEN',
      );
      const first = await request(app)
        .post('/api/v1/clients')
        .set(await as(staff))
        .send(client);
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      const created = data<{
        client: { id: string; revision: number };
        possibleDuplicates: unknown[];
      }>(first);
      expect(created.possibleDuplicates).toEqual([]);
      clientId = created.client.id;
      revision = created.client.revision;
      const second = data<{ possibleDuplicates: { id: string }[] }>(
        await request(app)
          .post('/api/v1/clients')
          .set(await as(staff))
          .send({ ...client, name: '  acme synthetic ' }),
      );
      expect(second.possibleDuplicates.map((d) => d.id)).toEqual([clientId]);
      expect(
        (
          await request(app)
            .get(`/api/v1/clients/${clientId}`)
            .set(await as(viewer))
        ).status,
      ).toBe(200);
    });

    it('validates GSTIN for registered Indian clients and rejects disabled currencies', async () => {
      const bad = expectError(
        await request(app)
          .post('/api/v1/clients')
          .set(await as(staff))
          .send({ ...client, taxStatus: 'REGISTERED', taxId: '27AAPFU0939F1ZW' }),
        422,
        'VALIDATION_FAILED',
      );
      expect(bad.error.fields[0]?.path).toBe('body.taxId');
      expectError(
        await request(app)
          .post('/api/v1/clients')
          .set(await as(staff))
          .send({ ...client, defaultCurrency: 'JPY' }),
        422,
        'VALIDATION_FAILED',
      );
    });

    it('detects concurrent edits', async () => {
      const ok = await request(app)
        .put(`/api/v1/clients/${clientId}`)
        .set(await as(staff))
        .send({ ...client, defaultTermsDays: 30, expectedRevision: revision });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      const stale = expectError(
        await request(app)
          .put(`/api/v1/clients/${clientId}`)
          .set(await as(staff))
          .send({ ...client, expectedRevision: revision }),
        409,
        'REVISION_CONFLICT',
      );
      expect(stale.error.latestRevision).toBe(revision + 1);
      revision += 1;
    });

    it('keeps exactly one primary contact and one default address per kind', async () => {
      let detail = data<{
        revision: number;
        contacts: { id: string; isPrimary: boolean }[];
        addresses: { kind: string; isDefault: boolean }[];
      }>(
        await request(app)
          .post(`/api/v1/clients/${clientId}/contacts`)
          .set(await as(staff))
          .send({
            name: 'First',
            email: 'First@Example.test',
            isPrimary: true,
            expectedRevision: revision,
          }),
      );
      detail = data(
        await request(app)
          .post(`/api/v1/clients/${clientId}/contacts`)
          .set(await as(staff))
          .send({ name: 'Second', isPrimary: true, expectedRevision: detail.revision }),
      );
      expect(detail.contacts.filter((c) => c.isPrimary)).toHaveLength(1);
      for (const line1 of ['1 Road', '2 Road']) {
        detail = data(
          await request(app)
            .post(`/api/v1/clients/${clientId}/addresses`)
            .set(await as(staff))
            .send({
              kind: 'BILLING',
              line1,
              city: 'Pune',
              stateCode: '27',
              country: 'IN',
              isDefault: true,
              expectedRevision: detail.revision,
            }),
        );
      }
      expect(detail.addresses.filter((a) => a.kind === 'BILLING' && a.isDefault)).toHaveLength(1);
      revision = detail.revision;
    });

    it('archives with a reason; archived clients leave lists and cannot be selected or edited', async () => {
      expectError(
        await request(app)
          .post(`/api/v1/clients/${clientId}/archive`)
          .set(await as(staff))
          .send({ expectedRevision: revision }),
        422,
        'VALIDATION_FAILED',
      );
      const archived = data<{ archived: boolean; revision: number; archiveReason: string }>(
        await request(app)
          .post(`/api/v1/clients/${clientId}/archive`)
          .set(await as(staff))
          .send({ reason: 'No longer a client', expectedRevision: revision }),
      );
      expect(archived).toMatchObject({ archived: true, archiveReason: 'No longer a client' });
      const active = data<{ id: string }[]>(
        await request(app)
          .get('/api/v1/clients?search=acme')
          .set(await as(viewer)),
      );
      expect(active.map((c) => c.id)).not.toContain(clientId);
      const archivedList = data<{ id: string }[]>(
        await request(app)
          .get('/api/v1/clients?status=archived')
          .set(await as(viewer)),
      );
      expect(archivedList.map((c) => c.id)).toContain(clientId);
      await expect(
        createDirectoryRepository(pool).selectableClient(clientId),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expectError(
        await request(app)
          .put(`/api/v1/clients/${clientId}`)
          .set(await as(staff))
          .send({ ...client, expectedRevision: archived.revision }),
        422,
        'VALIDATION_FAILED',
      );
      expectError(
        await request(app)
          .delete(`/api/v1/clients/${clientId}`)
          .set(await as(admin)),
        404,
        'NOT_FOUND',
      ); // no delete exists
      const restored = data<{ archived: boolean }>(
        await request(app)
          .post(`/api/v1/clients/${clientId}/unarchive`)
          .set(await as(staff))
          .send({ expectedRevision: archived.revision }),
      );
      expect(restored.archived).toBe(false);
    });

    it('searches and pages through every client exactly once', async () => {
      for (let i = 0; i < 23; i++) {
        await request(app)
          .post('/api/v1/clients')
          .set(await as(staff))
          .send({ ...client, name: `Paging Client ${String(i).padStart(2, '0')}` });
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const url: string = `/api/v1/clients?search=paging&limit=10${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
        const res = await request(app)
          .get(url)
          .set(await as(viewer));
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        const body = res.body as { data: { name: string }[]; nextCursor: string | null };
        seen.push(...body.data.map((c) => c.name));
        cursor = body.nextCursor;
        pages += 1;
      } while (cursor !== null && pages < 10);
      expect(seen).toHaveLength(23);
      expect(new Set(seen).size).toBe(23);
      expect(seen).toEqual([...seen].sort());
      // A cursor is bound to its filters.
      const first = (
        await request(app)
          .get('/api/v1/clients?search=paging&limit=10')
          .set(await as(viewer))
      ).body as { nextCursor: string };
      expectError(
        await request(app)
          .get(`/api/v1/clients?search=other&cursor=${encodeURIComponent(first.nextCursor)}`)
          .set(await as(viewer)),
        422,
        'VALIDATION_FAILED',
      );
    });
  });

  describe('services and categories', () => {
    it('keep prices as exact decimal strings and archive instead of deleting', async () => {
      const cat = await request(app)
        .post('/api/v1/service-categories')
        .set(await as(staff))
        .send({ name: 'Design' });
      expect(cat.status).toBe(201);
      expectError(
        await request(app)
          .post('/api/v1/service-categories')
          .set(await as(staff))
          .send({ name: 'design' }),
        422,
        'VALIDATION_FAILED',
      );
      const categoryId = data<{ id: string }>(cat).id;
      expectError(
        await request(app)
          .post('/api/v1/services')
          .set(await as(staff))
          .send({
            name: 'Logo',
            description: '',
            unit: 'SERVICE',
            defaultPrice: 10000.5,
            currency: 'INR',
          }),
        422,
        'VALIDATION_FAILED',
      );
      const created = await request(app)
        .post('/api/v1/services')
        .set(await as(staff))
        .send({
          categoryId,
          name: 'Logo design',
          description: 'Brand mark',
          sacHsn: '998391',
          unit: 'service',
          defaultPrice: '10000.5',
          currency: 'INR',
        });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const svc = data<{
        id: string;
        defaultPrice: string;
        unit: string;
        categoryName: string;
        revision: number;
      }>(created);
      expect(svc).toMatchObject({
        defaultPrice: '10000.50',
        unit: 'SERVICE',
        categoryName: 'Design',
      });
      const archived = data<{ archived: boolean }>(
        await request(app)
          .post(`/api/v1/services/${svc.id}/archive`)
          .set(await as(staff))
          .send({ expectedRevision: svc.revision }),
      );
      expect(archived.archived).toBe(true);
      const active = data<{ id: string }[]>(
        await request(app)
          .get('/api/v1/services')
          .set(await as(viewer)),
      );
      expect(active.map((s) => s.id)).not.toContain(svc.id);
      expectError(
        await request(app)
          .post('/api/v1/services')
          .set(await as(viewer))
          .send({
            name: 'X',
            description: '',
            unit: 'SERVICE',
            defaultPrice: '1',
            currency: 'INR',
          }),
        403,
        'FORBIDDEN',
      );
    });
  });

  describe('logs (AT-26: no sensitive values)', () => {
    it('never contain account numbers, tax IDs or search terms', () => {
      expect(logLines.length).toBeGreaterThan(50);
      const text = logLines.join('\n');
      expect(text).not.toContain('123456789012');
      expect(text).not.toContain(GSTIN);
      expect(text).not.toContain('paging'); // search terms live in the query string
    });
  });

  describe('audit (AT-21)', () => {
    it('records settings and directory changes without sensitive values', async () => {
      const r = await pool.query<{ action: string; summary: unknown }>(
        'SELECT action, summary FROM billing.audit_logs',
      );
      const actions = new Set(r.rows.map((x) => x.action));
      for (const a of [
        'settings.company_published',
        'settings.registration_approved',
        'settings.sequence_created',
        'settings.bank_account_added',
        'client.created',
        'client.archived',
        'service.created',
      ]) {
        expect(actions.has(a), a).toBe(true);
      }
      const text = JSON.stringify(r.rows);
      expect(text).not.toContain(GSTIN); // tax IDs are masked in audit summaries
      expect(text).not.toContain('123456789012');
    });
  });
});
