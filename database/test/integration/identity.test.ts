import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDatabase } from '../../src/testing/index.js';
import { DENIED, newTestDatabase, sqlState } from './helpers.js';

/**
 * M01b identity, access and audit (IMP-06; SR-01.3, SR-10.1; AT-01, AT-21, AT-22),
 * exercised with the runtime identities, not only the superuser.
 */
describe('M01b identity schema', () => {
  let db: TestDatabase;
  let api: pg.Client;

  beforeAll(async () => {
    db = await newTestDatabase();
    api = await db.connect('api');
  });
  afterAll(async () => {
    await api.end();
    await db.drop();
  });

  async function createUser(email: string, role: string, status = 'ACTIVE'): Promise<string> {
    const result = await api.query<{ id: string }>(
      `WITH u AS (
         INSERT INTO billing.users (auth_subject, email, display_name, status, disabled_at)
         VALUES ($1, $2, $3, $4::varchar, CASE WHEN $4::varchar = 'DISABLED' THEN now() END) RETURNING id)
       INSERT INTO billing.user_roles (user_id, role_id)
       SELECT u.id, r.id FROM u, billing.roles r WHERE r.code = $5 RETURNING user_id AS id`,
      [randomUUID(), email, `Synthetic ${role}`, status, role],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('user not created');
    return id;
  }

  describe('reference data (SRS-005 role matrix + D03)', () => {
    async function permissionsOf(role: string): Promise<string[]> {
      const r = await api.query<{ code: string }>(
        `SELECT p.code FROM billing.role_permissions rp
           JOIN billing.roles r ON r.id = rp.role_id JOIN billing.permissions p ON p.id = rp.permission_id
          WHERE r.code = $1 ORDER BY p.code`,
        [role],
      );
      return r.rows.map((row) => row.code);
    }

    it('seeds exactly the four roles', async () => {
      const r = await api.query<{ code: string }>('SELECT code FROM billing.roles ORDER BY code');
      expect(r.rows.map((x) => x.code)).toEqual(['ADMIN', 'FINANCE', 'STAFF', 'VIEWER']);
    });

    it('gives ADMIN every permission and keeps audit, team and settings admin-only (D03 #8)', async () => {
      const all = await api.query('SELECT 1 FROM billing.permissions');
      expect(await permissionsOf('ADMIN')).toHaveLength(all.rowCount ?? -1);
      for (const role of ['FINANCE', 'STAFF', 'VIEWER']) {
        const perms = await permissionsOf(role);
        for (const adminOnly of ['audit.read', 'team.manage', 'settings.manage']) {
          expect(perms, `${role} ${adminOnly}`).not.toContain(adminOnly);
        }
      }
    });

    it('keeps approval, issue and payments away from STAFF and VIEWER', async () => {
      for (const role of ['STAFF', 'VIEWER']) {
        const perms = await permissionsOf(role);
        for (const p of ['invoice.approve', 'invoice.issue', 'payment.record', 'payment.reverse']) {
          expect(perms, `${role} ${p}`).not.toContain(p);
        }
      }
      expect(await permissionsOf('VIEWER')).toEqual([
        'client.read',
        'dashboard.read',
        'invoice.read',
        'report.read',
        'service.read',
      ]);
    });

    it('runtime identities cannot change roles or permissions', async () => {
      expect(await sqlState(api, `UPDATE billing.roles SET label = 'x'`)).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.role_permissions SELECT r.id, p.id FROM billing.roles r, billing.permissions p LIMIT 1`,
        ),
      ).toBe(DENIED);
      expect(await sqlState(api, `DELETE FROM billing.permissions`)).toBe(DENIED);
    });
  });

  describe('users', () => {
    it('are never deleted by the runtime, and emails are unique case-insensitively', async () => {
      await createUser('unique.person@example.test', 'STAFF');
      expect(await sqlState(api, `DELETE FROM billing.users`)).toBe(DENIED);
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.users (auth_subject, email, display_name) VALUES (gen_random_uuid(), 'Unique.Person@example.test', 'x')`,
        ),
      ).toBe('23514'); // must be stored lower-case
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.users (auth_subject, email, display_name) VALUES (gen_random_uuid(), 'unique.person@example.test', 'x')`,
        ),
      ).toBe('23505');
    });

    it('allow only one role per user', async () => {
      const id = await createUser('one.role@example.test', 'STAFF');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.user_roles (user_id, role_id) SELECT '${id}', id FROM billing.roles WHERE code = 'VIEWER'`,
        ),
      ).toBe('23505');
    });
  });

  describe('last active administrator is protected in the database (SR-01.3)', () => {
    it('never blocks ordinary updates, even before any administrator exists', async () => {
      const first = await createUser('first.staff@example.test', 'STAFF');
      expect(
        await sqlState(api, `UPDATE billing.users SET last_seen_at = now() WHERE id = '${first}'`),
      ).toBe('OK');
      expect(
        await sqlState(
          api,
          `UPDATE billing.user_roles SET role_id = (SELECT id FROM billing.roles WHERE code = 'VIEWER') WHERE user_id = '${first}'`,
        ),
      ).toBe('OK');
    });

    it('blocks demoting or disabling the only active admin, even through direct SQL', async () => {
      const admin = await createUser('only.admin@example.test', 'ADMIN');
      expect(
        await sqlState(
          api,
          `UPDATE billing.user_roles SET role_id = (SELECT id FROM billing.roles WHERE code = 'STAFF') WHERE user_id = '${admin}'`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `UPDATE billing.users SET status = 'DISABLED', disabled_at = now() WHERE id = '${admin}'`,
        ),
      ).toBe('23514');
    });

    it('allows it once another active admin exists', async () => {
      const second = await createUser('second.admin@example.test', 'ADMIN');
      expect(
        await sqlState(
          api,
          `UPDATE billing.users SET status = 'DISABLED', disabled_at = now() WHERE id = '${second}'`,
        ),
      ).toBe('OK');
    });
  });

  describe('invitations', () => {
    it('allow one pending invitation per email and require lower-case emails', async () => {
      const insert = (email: string) =>
        sqlState(
          api,
          `INSERT INTO billing.invitations (email, role_id, expires_at)
           SELECT '${email}', id, now() + interval '72 hours' FROM billing.roles WHERE code = 'STAFF'`,
        );
      expect(await insert('invitee@example.test')).toBe('OK');
      expect(await insert('invitee@example.test')).toBe('23505');
      expect(await insert('Invitee2@example.test')).toBe('23514');
      expect(await sqlState(api, `DELETE FROM billing.invitations`)).toBe(DENIED);
    });
  });

  describe('audit log is append-only (SR-10.1; AT-21)', () => {
    const insertAudit = `INSERT INTO billing.audit_logs (actor_kind, action, entity_type, request_id, outcome, summary)
                         VALUES ('SYSTEM', 'test.event', 'test', gen_random_uuid(), 'SUCCESS', '{"k":"v"}')`;

    it('the API and worker can append; nobody can change or remove entries', async () => {
      expect(await sqlState(api, insertAudit)).toBe('OK');
      const worker = await db.connect('worker');
      const owner = await db.connect('migrator');
      try {
        expect(await sqlState(worker, insertAudit)).toBe('OK');
        expect(await sqlState(worker, 'SELECT * FROM billing.audit_logs')).toBe(DENIED);
        expect(await sqlState(api, `UPDATE billing.audit_logs SET outcome = 'FAILED'`)).toBe(
          DENIED,
        );
        expect(await sqlState(api, 'DELETE FROM billing.audit_logs')).toBe(DENIED);
        // Even the owning (migration) identity is blocked by the trigger.
        expect(await sqlState(owner, `UPDATE billing.audit_logs SET outcome = 'FAILED'`)).toBe(
          DENIED,
        );
        expect(await sqlState(owner, 'DELETE FROM billing.audit_logs')).toBe(DENIED);
        expect(await sqlState(owner, 'TRUNCATE billing.audit_logs')).toBe(DENIED);
      } finally {
        await worker.end();
        await owner.end();
      }
    });

    it('requires an actor for USER events and valid action names', async () => {
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.audit_logs (actor_kind, action, entity_type, request_id, outcome) VALUES ('USER', 'test.event', 't', gen_random_uuid(), 'SUCCESS')`,
        ),
      ).toBe('23514');
      expect(
        await sqlState(
          api,
          `INSERT INTO billing.audit_logs (actor_kind, action, entity_type, request_id, outcome) VALUES ('SYSTEM', 'DROP TABLE', 't', gen_random_uuid(), 'SUCCESS')`,
        ),
      ).toBe('23514');
    });
  });
});
