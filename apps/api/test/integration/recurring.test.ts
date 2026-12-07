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
 * IMP-31 recurring schedules, TX-04 (SR-13.1–2; AT-19/23): "Repeated occurrence creates one
 * draft; pause prevents new draft; never auto-issue; missed runs visible for review."
 * Real PostgreSQL, synthetic data.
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

describe('recurring schedules TX-04 (IMP-31)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let issuer: TestIssuer;
  let app: ReturnType<typeof createApp>;
  const people: Record<string, Person> = {};
  const ids = { client: '', client2: '', reg: '', eReg: '', profile: '' };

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
      applicationName: 'imp31-test',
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
    ids.client2 =
      (
        await pool.query<{ id: string }>(
          `INSERT INTO billing.clients (name, country, tax_status, default_currency, created_by) VALUES ('Beta Synthetic', 'IN', 'UNREGISTERED', 'INR', $1) RETURNING id`,
          [uid],
        )
      ).rows[0]?.id ?? '';
    for (const c of [ids.client, ids.client2])
      await pool.query(
        `INSERT INTO billing.client_addresses (client_id, kind, line1, city, state_code, country, is_default) VALUES ($1, 'BILLING', '1 Road', 'Pune', '27', 'IN', true)`,
        [c],
      );
    const identity = createIdentityRepository(pool);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: 'imp31-cursor-secret-0123456789abcdef', // gitleaks:allow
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

  interface ScheduleDto {
    id: string;
    state: string;
    revision: number;
    nextRunDate: string | null;
    upcoming: string[];
    occurrences: {
      id: string;
      scheduledDate: string;
      status: string;
      errorCode: string | null;
      invoiceId: string | null;
      invoiceState: string | null;
    }[];
  }
  const addDays = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const scheduleBody = (over: object = {}) => ({
    name: 'Monthly retainer',
    clientId: ids.client,
    registrationId: ids.reg,
    intervalUnit: 'MONTH',
    intervalCount: 1,
    startDate: today,
    currency: 'INR',
    termsDays: 15,
    lines: [
      { description: 'Retainer', quantity: '1', unitPrice: '50000', taxProfileId: ids.profile },
    ],
    ...over,
  });
  const get = async (id: string, who = 'finance') =>
    data<ScheduleDto>(
      await request(app)
        .get(`/api/v1/recurring/${id}`)
        .set(await as(who)),
    );
  const command = async (id: string, op: string, who = 'finance') => {
    const s = await get(id);
    return post(who, `/recurring/${id}/${op}`, { expectedRevision: s.revision }, null);
  };
  async function activeSchedule(over: object = {}): Promise<ScheduleDto> {
    const res = await post('finance', '/recurring', scheduleBody(over));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const s = data<ScheduleDto>(res);
    const a = await command(s.id, 'activate');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    return data<ScheduleDto>(a);
  }
  /** Pretend the schedule was due on `date` (the timer has not run since). */
  const dueOn = (id: string, date: string) =>
    pool.query('UPDATE billing.recurring_invoices SET next_run_date = $2 WHERE id = $1', [
      id,
      date,
    ]);
  const run = async () => {
    const res = await post('finance', '/recurring/run', {}, null);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return data<{ created: number; review: number; failed: number }>(res);
  };
  const draftsOf = async (id: string) =>
    (
      await pool.query<{ state: string; issue_date: string; due_date: string }>(
        `SELECT i.state, i.issue_date::text, i.due_date::text
           FROM billing.invoices i JOIN billing.recurring_occurrences o ON o.id = i.source_occurrence_id
          WHERE o.recurring_id = $1 ORDER BY i.issue_date`,
        [id],
      )
    ).rows;

  it('only finance and admins manage schedules; activation sets the next date', async () => {
    expect((await post('staff', '/recurring', scheduleBody())).status).toBe(403);
    expect((await post('viewer', '/recurring', scheduleBody())).status).toBe(403);
    expectError(
      await post('finance', '/recurring', scheduleBody({ timezone: 'Mars/Olympus' })),
      422,
      'VALIDATION_FAILED',
      'unknown_timezone',
    );
    const res = await post('finance', '/recurring', scheduleBody({ startDate: '2027-01-31' }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const s = data<ScheduleDto>(res);
    expect(s.state).toBe('DRAFT');
    expect(s.upcoming.slice(0, 3)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    const a = await command(s.id, 'activate', 'admin');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(data<ScheduleDto>(a).nextRunDate).toBe('2027-01-31');
    // Terms are locked while active.
    const locked = await request(app)
      .patch(`/api/v1/recurring/${s.id}`)
      .set(await as('finance'))
      .send({ ...scheduleBody(), expectedRevision: data<ScheduleDto>(a).revision });
    expectError(locked, 422, 'VALIDATION_FAILED', 'active');
  });

  it('a repeated or concurrent run creates one draft per date, and only drafts', async () => {
    const s = await activeSchedule({ intervalUnit: 'DAY', name: 'Daily support' });
    await dueOn(s.id, addDays(today, -1));
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.created + b.created).toBe(2);
    await run();
    const drafts = await draftsOf(s.id);
    expect(drafts.map((d) => d.issue_date)).toEqual([addDays(today, -1), today]);
    expect(drafts.every((d) => d.state === 'DRAFT')).toBe(true); // never auto-issued
    expect(drafts[0]?.due_date).toBe(addDays(today, 14));
    const after = await get(s.id);
    expect(after.nextRunDate).toBe(addDays(today, 1)); // advanced exactly once per date
    expect(after.occurrences.map((o) => o.status)).toEqual(['DRAFT_CREATED', 'DRAFT_CREATED']);
  });

  it('a paused schedule creates no draft; resume continues from today', async () => {
    const s = await activeSchedule({ intervalUnit: 'WEEK', name: 'Weekly' });
    expect((await command(s.id, 'pause')).status).toBe(200);
    await dueOn(s.id, addDays(today, -1));
    await run();
    expect(await draftsOf(s.id)).toEqual([]);
    const r = await command(s.id, 'resume');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const resumed = data<ScheduleDto>(r);
    expect(resumed.state).toBe('ACTIVE');
    expect((resumed.nextRunDate ?? '') >= today).toBe(true);
  });

  it('a missed run goes to review; generating it twice gives the same draft; skip records why', async () => {
    const s = await activeSchedule({ name: 'Missed', intervalUnit: 'YEAR' });
    await dueOn(s.id, addDays(today, -10));
    const sum = await run();
    expect(sum.review).toBeGreaterThanOrEqual(1);
    const missed = (await get(s.id)).occurrences.find(
      (o) => o.scheduledDate === addDays(today, -10),
    );
    expect(missed?.status).toBe('REVIEW');
    expect(missed?.errorCode).toBe('MISSED_RUN');
    expect(await draftsOf(s.id)).toEqual([]); // not silently back-filled
    const path = `/recurring/${s.id}/occurrences/${missed?.id ?? ''}/retry`;
    const key = randomUUID();
    const first = await post('finance', path, {}, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await post('finance', path, {}, randomUUID());
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await draftsOf(s.id)).toHaveLength(1);
    expect((await get(s.id)).occurrences[0]?.invoiceState).toBe('DRAFT');
    // Staff cannot generate; skipping a created occurrence is refused.
    expect((await post('staff', path, {}, randomUUID())).status).toBe(403);
    expectError(
      await post('finance', `/recurring/${s.id}/occurrences/${missed?.id ?? ''}/skip`, {
        reason: 'Client left',
      }),
      422,
      'VALIDATION_FAILED',
      'not_skippable',
    );
  });

  it('a draft that cannot be created is FAILED with a reason, and can be skipped', async () => {
    const s = await activeSchedule({ clientId: ids.client2, name: 'Failing' });
    await pool.query(
      `UPDATE billing.clients SET archived_at = now(), archive_reason = 'Synthetic test' WHERE id = $1`,
      [ids.client2],
    );
    await dueOn(s.id, today);
    const sum = await run();
    expect(sum.failed).toBeGreaterThanOrEqual(1);
    const failed = (await get(s.id)).occurrences[0];
    expect(failed?.status).toBe('FAILED');
    expect(failed?.errorCode).not.toBeNull();
    expect(await draftsOf(s.id)).toEqual([]);
    const skip = await post('finance', `/recurring/${s.id}/occurrences/${failed?.id ?? ''}/skip`, {
      reason: 'Client archived; contract ended',
    });
    expect(skip.status, JSON.stringify(skip.body)).toBe(200);
    expect(data<ScheduleDto>(skip).occurrences[0]?.status).toBe('SKIPPED');
    const audit = await pool.query(
      `SELECT action FROM billing.audit_logs WHERE entity_id = $1 ORDER BY event_at`,
      [s.id],
    );
    expect(audit.rows.map((r: { action: string }) => r.action)).toEqual(
      expect.arrayContaining([
        'recurring.drafted',
        'recurring.activated',
        'recurring.occurrence_failed',
        'recurring.occurrence_skipped',
      ]),
    );
  });

  it('the database enforces the occurrence key and the draft link', async () => {
    const s = await activeSchedule({ name: 'Guards' });
    await pool.query(
      `INSERT INTO billing.recurring_occurrences (recurring_id, scheduled_date, schedule_revision) VALUES ($1, '2030-01-01', 1)`,
      [s.id],
    );
    await expect(
      pool.query(
        `INSERT INTO billing.recurring_occurrences (recurring_id, scheduled_date, schedule_revision) VALUES ($1, '2030-01-01', 1)`,
        [s.id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      pool.query(
        `UPDATE billing.recurring_occurrences SET status = 'DRAFT_CREATED' WHERE recurring_id = $1`,
        [s.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      pool.query('DELETE FROM billing.recurring_occurrences WHERE recurring_id = $1', [s.id]),
    ).rejects.toBeTruthy();
    await expect(
      pool.query(
        `INSERT INTO billing.recurring_invoice_items (recurring_id, position, quantity, unit_price) VALUES ($1, 9, 1, 1)`,
        [s.id],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
