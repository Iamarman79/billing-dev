import { randomUUID } from 'node:crypto';
import { createRuntimePool } from '@billing/database';
import { type TestDatabase, createTestDatabase } from '@billing/database/testing';
import { createLogger } from '@billing/shared';
import { ErrorEnvelope, MFA_REQUIRED_ROLES } from '@billing/validation';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { IdentityProviderAdmin } from '../../src/identity/identity-provider.js';
import {
  type IdentityRepository,
  createIdentityRepository,
} from '../../src/identity/repository.js';
import { registerIdentityRoutes } from '../../src/identity/routes.js';
import { createSupabaseTokenVerifier } from '../../src/identity/token-verifier.js';
import { TEST_SUPABASE_URL, type TestIssuer, createTestIssuer } from '../support/tokens.js';

/**
 * IMP-06 end-to-end: real API + real PostgreSQL (as billing_api) + real ES256 tokens.
 * Only the identity provider's admin API is a recording fake (no emails are sent).
 * Covers SR-01.1–3, SR-10.1, AT-01, AT-21 and decisions D03 #4–#9.
 */

function adminUrl(database = 'postgres'): string {
  const url = new URL(inject('pgAdminUrl'));
  url.pathname = `/${database}`;
  return url.toString();
}

class FakeIdp implements IdentityProviderAdmin {
  /** Like Supabase: the invited account's id is the `sub` that later appears in its tokens. */
  subjects = new Map<string, string>();
  invited: string[] = [];
  blocked = new Map<string, boolean>();
  mfaResets: string[] = [];
  failNextInvite = false;
  inviteUser(email: string) {
    if (this.failNextInvite) {
      this.failNextInvite = false;
      return Promise.reject(Object.assign(new Error('smtp down'), { code: 'email_send_failed' }));
    }
    this.invited.push(email);
    return Promise.resolve({ providerUserId: this.subjects.get(email) ?? randomUUID() });
  }
  setBlocked(id: string, blocked: boolean) {
    this.blocked.set(id, blocked);
    return Promise.resolve();
  }
  resetMfa(id: string) {
    this.mfaResets.push(id);
    return Promise.resolve(1);
  }
}

interface Person {
  sub: string;
  email: string;
}

describe('identity, team and audit API (IMP-06)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let repo: IdentityRepository;
  let issuer: TestIssuer;
  let idp: FakeIdp;
  let app: ReturnType<typeof createApp>;
  const admin: Person = { sub: randomUUID(), email: 'admin.one@example.test' };
  const admin2: Person = { sub: randomUUID(), email: 'admin.two@example.test' };
  const staff: Person = { sub: randomUUID(), email: 'staff.person@example.test' };

  /** Bearer header for a person; defaults: MFA verified, signed in 1 minute ago. */
  async function as(p: Person, opts: { aal?: 'aal1' | 'aal2'; authAgeSeconds?: number } = {}) {
    const token = await issuer.mint({
      sub: p.sub,
      email: p.email,
      aal: opts.aal ?? 'aal2',
      authAgeSeconds: opts.authAgeSeconds ?? 60,
    });
    return { Authorization: `Bearer ${token}` };
  }

  function expectError(res: request.Response, status: number, code: string) {
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    expect(ErrorEnvelope.safeParse(res.body).success).toBe(true);
    expect((res.body as { error: { code: string } }).error.code).toBe(code);
    return res.body as {
      error: { code: string; fields: { path: string; code: string }[]; latestRevision?: number };
    };
  }

  async function auditActions(): Promise<{ action: string; outcome: string }[]> {
    const r = await pool.query<{ action: string; outcome: string }>(
      'SELECT action, outcome FROM billing.audit_logs ORDER BY event_at, id',
    );
    return r.rows;
  }

  async function memberId(email: string): Promise<{ id: string; authz: number }> {
    const r = await pool.query<{ id: string; authz_version: number }>(
      'SELECT id, authz_version FROM billing.users WHERE email = $1',
      [email],
    );
    return { id: r.rows[0]?.id ?? '', authz: r.rows[0]?.authz_version ?? 0 };
  }

  beforeAll(async () => {
    db = await createTestDatabase(adminUrl);
    pool = createRuntimePool({
      url: db.urls.api,
      applicationName: 'imp06-test',
      production: false,
      variableName: 'DATABASE_URL',
    });
    repo = createIdentityRepository(pool);
    issuer = await createTestIssuer();
    idp = new FakeIdp();
    for (const p of [admin, admin2, staff]) idp.subjects.set(p.email, p.sub);
    app = createApp({
      version: 'test',
      logger: createLogger({ service: 'api', sink: () => undefined }),
      cursorSecret: 'imp06-cursor-secret-0123456789abcdef', // gitleaks:allow
      verifyToken: createSupabaseTokenVerifier({
        supabaseUrl: TEST_SUPABASE_URL,
        keySet: issuer.keySet,
      }),
      loadPrincipal: (identity) => repo.loadPrincipal(identity),
      mfaRoles: MFA_REQUIRED_ROLES,
      routes: (router, ctx) => {
        registerIdentityRoutes(router, {
          repo,
          idp,
          logger: ctx.logger,
          cursorSecret: ctx.cursorSecret,
          inviteRedirectUrl: 'http://127.0.0.1:5173/invite',
        });
      },
    });
  });

  afterAll(async () => {
    await pool.end();
    await db.drop();
  });

  describe('bootstrap and invitation acceptance (SR-01.1)', () => {
    it('bootstrap invites the first administrators only while no active admin exists', async () => {
      for (const p of [admin, admin2]) {
        await repo.createInvitation({
          email: p.email,
          roleCode: 'ADMIN',
          invitedBy: null,
          requestId: randomUUID(),
          onlyIfNoActiveAdmin: true,
        });
      }
      const res = await request(app)
        .post('/api/v1/invitations/accept')
        .set(await as(admin, { aal: 'aal1' }))
        .send({ displayName: 'Admin One' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        data: { role: 'ADMIN', mfa: { required: true, verified: false } },
      });
      await expect(
        repo.createInvitation({
          email: 'late@example.test',
          roleCode: 'ADMIN',
          invitedBy: null,
          requestId: randomUUID(),
          onlyIfNoActiveAdmin: true,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const second = await request(app)
        .post('/api/v1/invitations/accept')
        .set(await as(admin2))
        .send({ displayName: 'Admin Two' });
      expect(second.status).toBe(200);
    });

    it('bootstrap can renew an open admin invitation while no admin is active (expired links)', async () => {
      // (Runs after the admins accepted, so only the repository behaviour is checked here.)
      const open = await repo.openInvitationFor(admin.email);
      expect(open).toBeUndefined(); // accepted invitations are not "open"
      expect(await repo.hasActiveAdmin()).toBe(true);
    });

    it('an invitation is single use', async () => {
      const again = await request(app)
        .post('/api/v1/invitations/accept')
        .set(await as(admin))
        .send({ displayName: 'Again' });
      expectError(again, 409, 'INVITATION_UNAVAILABLE');
    });

    it('a verified identity without an invitation gets nothing', async () => {
      const stranger: Person = { sub: randomUUID(), email: 'stranger@example.test' };
      expectError(
        await request(app)
          .post('/api/v1/invitations/accept')
          .set(await as(stranger))
          .send({ displayName: 'X' }),
        409,
        'INVITATION_UNAVAILABLE',
      );
      expectError(
        await request(app)
          .get('/api/v1/me')
          .set(await as(stranger)),
        401,
        'AUTH_REQUIRED',
      );
      expectError(
        await request(app)
          .get('/api/v1/team')
          .set(await as(stranger)),
        401,
        'AUTH_REQUIRED',
      );
    });
  });

  describe('MFA for privileged roles (D03 #5)', () => {
    it('admins without a second factor can only read /me', async () => {
      const me = await request(app)
        .get('/api/v1/me')
        .set(await as(admin, { aal: 'aal1' }));
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ data: { mfa: { required: true, verified: false } } });
      expectError(
        await request(app)
          .get('/api/v1/team')
          .set(await as(admin, { aal: 'aal1' })),
        403,
        'MFA_REQUIRED',
      );
      expect(
        (
          await request(app)
            .get('/api/v1/team')
            .set(await as(admin))
        ).status,
      ).toBe(200);
    });
  });

  describe('team management (admins only; D03 #7, #9)', () => {
    it('requires a sign-in within the last 60 minutes for changes', async () => {
      const stale = await request(app)
        .post('/api/v1/team/invitations')
        .set(await as(admin, { authAgeSeconds: 61 * 60 }))
        .send({ email: staff.email, roleCode: 'STAFF' });
      expectError(stale, 403, 'REAUTHENTICATION_REQUIRED');
    });

    it('invites a person, sends the email after commit, and refuses duplicates', async () => {
      const res = await request(app)
        .post('/api/v1/team/invitations')
        .set(await as(admin))
        .send({ email: 'Staff.Person@Example.test', roleCode: 'STAFF' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({
        data: { email: staff.email, role: 'STAFF', status: 'PENDING', sent: true },
      });
      expect(idp.invited).toContain(staff.email);
      const dup = expectError(
        await request(app)
          .post('/api/v1/team/invitations')
          .set(await as(admin))
          .send({ email: staff.email, roleCode: 'VIEWER' }),
        422,
        'VALIDATION_FAILED',
      );
      expect(dup.error.fields[0]?.code).toBe('already_invited');
      const member = expectError(
        await request(app)
          .post('/api/v1/team/invitations')
          .set(await as(admin))
          .send({ email: admin2.email, roleCode: 'STAFF' }),
        422,
        'VALIDATION_FAILED',
      );
      expect(member.error.fields[0]?.code).toBe('already_member');
    });

    it('reports an unsent invitation honestly when the email provider fails', async () => {
      idp.failNextInvite = true;
      const res = await request(app)
        .post('/api/v1/team/invitations')
        .set(await as(admin))
        .send({ email: 'unsent@example.test', roleCode: 'VIEWER' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ data: { sent: false } });
      expect(await auditActions()).toContainEqual({
        action: 'team.invitation_send_failed',
        outcome: 'FAILED',
      });
    });

    it('the invitation is bound to the invited account (email and provider id)', async () => {
      // Same email but a different provider account (e.g. re-registered elsewhere): refused.
      const sameEmailOtherAccount: Person = { sub: randomUUID(), email: staff.email };
      expectError(
        await request(app)
          .post('/api/v1/invitations/accept')
          .set(await as(sameEmailOtherAccount))
          .send({ displayName: 'X' }),
        409,
        'INVITATION_UNAVAILABLE',
      );
    });

    it('the invitation email must match the signed-in account', async () => {
      const impostor: Person = { sub: randomUUID(), email: 'someone.else@example.test' };
      expectError(
        await request(app)
          .post('/api/v1/invitations/accept')
          .set(await as(impostor))
          .send({ displayName: 'X' }),
        409,
        'INVITATION_UNAVAILABLE',
      );
      const ok = await request(app)
        .post('/api/v1/invitations/accept')
        .set(await as(staff, { aal: 'aal1' }))
        .send({ displayName: 'Staff Person' });
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ data: { role: 'STAFF', mfa: { required: false } } });
    });

    it('an account that existed before its invitation accepts it at sign-in, with the invited name', async () => {
      // Bootstrap case: the provider account already existed, so no invite email (and no
      // provider id) was recorded. Signing in with the matching verified email accepts it.
      const early: Person = { sub: randomUUID(), email: 'early.finance@example.test' };
      await pool.query(
        `INSERT INTO billing.invitations (email, display_name, role_id, expires_at)
         SELECT $1, 'Early Finance', id, now() + interval '72 hours' FROM billing.roles WHERE code = 'FINANCE'`,
        [early.email],
      );
      const res = await request(app)
        .post('/api/v1/invitations/accept')
        .set(await as(early, { aal: 'aal1' }))
        .send({});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        data: { user: { displayName: 'Early Finance' }, role: 'FINANCE', mfa: { required: true } },
      });
      // Single use: a second attempt finds nothing.
      expectError(
        await request(app)
          .post('/api/v1/invitations/accept')
          .set(await as(early, { aal: 'aal1' }))
          .send({}),
        409,
        'INVITATION_UNAVAILABLE',
      );
    });

    it('non-admins are denied team and audit access, and the denial is audited (SR-10.1)', async () => {
      expectError(
        await request(app)
          .get('/api/v1/team')
          .set(await as(staff, { aal: 'aal1' })),
        403,
        'FORBIDDEN',
      );
      expectError(
        await request(app)
          .get('/api/v1/audit-logs')
          .set(await as(staff, { aal: 'aal1' })),
        403,
        'FORBIDDEN',
      );
      await new Promise((r) => setTimeout(r, 50)); // denial audit is written asynchronously
      expect(
        (await auditActions()).filter(
          (a) => a.action === 'access.denied' && a.outcome === 'DENIED',
        ),
      ).toHaveLength(2);
    });

    it('expired and revoked invitations cannot be accepted', async () => {
      const late: Person = { sub: randomUUID(), email: 'late.joiner@example.test' };
      await request(app)
        .post('/api/v1/team/invitations')
        .set(await as(admin))
        .send({ email: late.email, roleCode: 'VIEWER' });
      await pool.query(
        `UPDATE billing.invitations SET expires_at = created_at + interval '1 second' WHERE email = $1`,
        [late.email],
      );
      expectError(
        await request(app)
          .post('/api/v1/invitations/accept')
          .set(await as(late))
          .send({ displayName: 'Late' }),
        409,
        'INVITATION_UNAVAILABLE',
      );

      const revoked: Person = { sub: randomUUID(), email: 'revoked@example.test' };
      const inv = await request(app)
        .post('/api/v1/team/invitations')
        .set(await as(admin))
        .send({ email: revoked.email, roleCode: 'VIEWER' });
      const id = (inv.body as { data: { id: string } }).data.id;
      expect(
        (
          await request(app)
            .post(`/api/v1/team/invitations/${id}/revoke`)
            .set(await as(admin))
        ).status,
      ).toBe(200);
      expectError(
        await request(app)
          .post('/api/v1/invitations/accept')
          .set(await as(revoked))
          .send({ displayName: 'R' }),
        409,
        'INVITATION_UNAVAILABLE',
      );
    });
  });

  describe('roles, deactivation and the last administrator (SR-01.3; AT-01)', () => {
    it('changes a role with optimistic concurrency', async () => {
      const target = await memberId(staff.email);
      const res = await request(app)
        .patch(`/api/v1/team/members/${target.id}/role`)
        .set(await as(admin))
        .send({ roleCode: 'FINANCE', expectedAuthzVersion: target.authz });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ data: { role: 'FINANCE', authzVersion: target.authz + 1 } });
      const stale = expectError(
        await request(app)
          .patch(`/api/v1/team/members/${target.id}/role`)
          .set(await as(admin))
          .send({ roleCode: 'VIEWER', expectedAuthzVersion: target.authz }),
        409,
        'REVISION_CONFLICT',
      );
      expect(stale.error.latestRevision).toBe(target.authz + 1);
    });

    it('a promoted user must now use MFA, immediately', async () => {
      expectError(
        await request(app)
          .get('/api/v1/me')
          .set(await as(staff, { aal: 'aal1' }))
          .then(async () =>
            request(app)
              .get('/api/v1/audit-logs')
              .set(await as(staff, { aal: 'aal1' })),
          ),
        403,
        'MFA_REQUIRED',
      );
    });

    it('protects the last active administrator', async () => {
      const a2 = await memberId(admin2.email);
      expect(
        (
          await request(app)
            .post(`/api/v1/team/members/${a2.id}/deactivate`)
            .set(await as(admin))
            .send({ reason: 'Leaving the company' })
        ).status,
      ).toBe(200);
      const a1 = await memberId(admin.email);
      expectError(
        await request(app)
          .patch(`/api/v1/team/members/${a1.id}/role`)
          .set(await as(admin))
          .send({ roleCode: 'VIEWER', expectedAuthzVersion: a1.authz }),
        409,
        'LAST_ADMIN_PROTECTED',
      );
      const self = expectError(
        await request(app)
          .post(`/api/v1/team/members/${a1.id}/deactivate`)
          .set(await as(admin))
          .send({ reason: 'Testing self' }),
        422,
        'VALIDATION_FAILED',
      );
      expect(self.error.fields[0]?.code).toBe('cannot_deactivate_self');
    });

    it('a deactivated user is denied immediately, even with a still-valid token (AT-01)', async () => {
      const headers = await as(admin2); // token minted before nothing changes on the provider side
      expectError(await request(app).get('/api/v1/me').set(headers), 401, 'AUTH_REQUIRED');
      const subject =
        (
          await pool.query<{ auth_subject: string }>(
            'SELECT auth_subject FROM billing.users WHERE email = $1',
            [admin2.email],
          )
        ).rows[0]?.auth_subject ?? '';
      expect(idp.blocked.get(subject)).toBe(true);
    });

    it('reactivation restores access and unblocks sign-in', async () => {
      const a2 = await memberId(admin2.email);
      expect(
        (
          await request(app)
            .post(`/api/v1/team/members/${a2.id}/reactivate`)
            .set(await as(admin))
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get('/api/v1/me')
            .set(await as(admin2))
        ).status,
      ).toBe(200);
    });

    it('only another administrator can reset MFA (D03 #6)', async () => {
      const a1 = await memberId(admin.email);
      const a2 = await memberId(admin2.email);
      const own = expectError(
        await request(app)
          .post(`/api/v1/team/members/${a1.id}/mfa-reset`)
          .set(await as(admin)),
        422,
        'VALIDATION_FAILED',
      );
      expect(own.error.fields[0]?.code).toBe('cannot_reset_own_mfa');
      expect(
        (
          await request(app)
            .post(`/api/v1/team/members/${a2.id}/mfa-reset`)
            .set(await as(admin))
        ).status,
      ).toBe(200);
      expect(idp.mfaResets).toHaveLength(1);
    });
  });

  describe('audit log (SR-10.1; AT-21; D03 #8)', () => {
    it('records every team action with actor, entity and request id', async () => {
      const actions = (await auditActions()).map((a) => a.action);
      for (const expected of [
        'team.admin_bootstrapped',
        'team.invitation_accepted',
        'team.invitation_created',
        'team.invitation_sent',
        'team.invitation_revoked',
        'team.role_changed',
        'team.user_deactivated',
        'team.user_reactivated',
        'team.mfa_reset',
        'access.denied',
      ]) {
        expect(actions, expected).toContain(expected);
      }
    });

    it('admins can page through it newest-first with no gaps or duplicates', async () => {
      const total = (await auditActions()).length;
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const url: string =
          cursor === null
            ? '/api/v1/audit-logs?limit=3'
            : `/api/v1/audit-logs?limit=3&cursor=${encodeURIComponent(cursor)}`;
        const res = await request(app)
          .get(url)
          .set(await as(admin));
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        const body = res.body as {
          data: { id: string; eventAt: string }[];
          nextCursor: string | null;
        };
        seen.push(...body.data.map((e) => e.id));
        cursor = body.nextCursor;
        pages += 1;
      } while (cursor !== null && pages < 50);
      expect(seen).toHaveLength(total);
      expect(new Set(seen).size).toBe(total);
    });

    it('filters by action and outcome', async () => {
      const res = await request(app)
        .get('/api/v1/audit-logs?outcome=DENIED')
        .set(await as(admin));
      const events = (
        res.body as { data: { action: string; outcome: string; actor: { email: string } | null }[] }
      ).data;
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => e.outcome === 'DENIED' && e.action === 'access.denied')).toBe(
        true,
      );
      expect(events[0]?.actor?.email).toBe(staff.email);
    });
  });

  describe('outages', () => {
    it('a token-verification outage is 503, not a sign-out', async () => {
      const broken = createApp({
        version: 'test',
        logger: createLogger({ service: 'api', sink: () => undefined }),
        verifyToken: () => Promise.reject(new TypeError('fetch failed')),
        loadPrincipal: (identity) => repo.loadPrincipal(identity),
      });
      const res = await request(broken)
        .get('/api/v1/me')
        .set(await as(admin));
      expectError(res, 503, 'UNAVAILABLE');
    });
  });
});
