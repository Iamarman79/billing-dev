import type { AuditEvent, Invitation, RoleCodeDto, TeamMember } from '@billing/validation';
import type pg from 'pg';
import type { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import type { Principal, VerifiedIdentity } from '../http/auth.js';

/**
 * Identity, team and audit persistence (IMP-06), always as the `billing_api` runtime
 * identity. Every mutation runs in one transaction together with its audit event
 * (BSD-006 §15: "audit … in same txn"). No external calls happen in here.
 */

/** Either the pool or a client inside a transaction. */
type Db = pg.Pool | pg.PoolClient;

export const INVITATION_TTL_HOURS = 72; // D03 #7
const LAST_ADMIN_LOCK = 4_243_101; // advisory lock serialising admin-count checks

export interface AuditInput {
  readonly actorId: string | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId?: string | null;
  readonly requestId: string;
  readonly outcome: 'SUCCESS' | 'DENIED' | 'FAILED';
  readonly summary?: Record<string, unknown>;
}

interface MemberRow {
  id: string;
  auth_subject: string;
  email: string;
  display_name: string;
  role: RoleCodeDto;
  status: 'ACTIVE' | 'DISABLED';
  authz_version: number;
  created_at: Date;
  last_seen_at: Date | null;
}

interface InvitationRow {
  id: string;
  email: string;
  display_name: string | null;
  role: RoleCodeDto;
  status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';
  provider_ref: string | null;
  expires_at: Date;
  created_at: Date;
}

const MEMBER_SELECT = `
  SELECT u.id, u.auth_subject, u.email, u.display_name, r.code AS role, u.status,
         u.authz_version, u.created_at, u.last_seen_at
    FROM billing.users u
    JOIN billing.user_roles ur ON ur.user_id = u.id
    JOIN billing.roles r ON r.id = ur.role_id`;

const INVITATION_SELECT = `
  SELECT i.id, i.email, i.display_name, r.code AS role, i.status, i.provider_ref,
         i.expires_at, i.created_at
    FROM billing.invitations i JOIN billing.roles r ON r.id = i.role_id`;

export function toMember(row: MemberRow): z.input<typeof TeamMember> {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    authzVersion: row.authz_version,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at?.toISOString() ?? null,
  };
}

export function toInvitation(row: InvitationRow): z.input<typeof Invitation> {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    sent: row.provider_ref !== null,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

function isCheckViolation(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

export type Member = MemberRow;
export type InvitationRecord = InvitationRow;

export function createIdentityRepository(pool: pg.Pool) {
  async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      // The database's last-admin trigger (23514 at COMMIT) is the backstop.
      if (isCheckViolation(error, '23514') && (error as Error).message.includes('administrator')) {
        throw new ApiError('LAST_ADMIN_PROTECTED');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function audit(c: Db, event: AuditInput): Promise<void> {
    await c.query(
      `INSERT INTO billing.audit_logs (actor_id, actor_kind, action, entity_type, entity_id, request_id, outcome, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        event.actorId,
        event.actorId === null ? 'SYSTEM' : 'USER',
        event.action,
        event.entityType,
        event.entityId ?? null,
        event.requestId,
        event.outcome,
        JSON.stringify(event.summary ?? {}),
      ],
    );
  }

  async function memberById(c: Db, id: string, lock = false): Promise<MemberRow> {
    const result = await c.query<MemberRow>(
      `${MEMBER_SELECT} WHERE u.id = $1${lock ? ' FOR UPDATE OF u, ur' : ''}`,
      [id],
    );
    const row = result.rows[0];
    if (row === undefined) throw new ApiError('NOT_FOUND');
    return row;
  }

  /** Throws LAST_ADMIN_PROTECTED if removing `target` would leave no active admin. */
  async function assertOtherActiveAdmin(c: Db, target: MemberRow): Promise<void> {
    if (target.role !== 'ADMIN' || target.status !== 'ACTIVE') return;
    await c.query('SELECT pg_advisory_xact_lock($1)', [LAST_ADMIN_LOCK]);
    const others = await c.query(
      `${MEMBER_SELECT} WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE' AND u.id <> $1`,
      [target.id],
    );
    if (others.rowCount === 0) throw new ApiError('LAST_ADMIN_PROTECTED');
  }

  async function expireStaleInvitations(c: Db): Promise<void> {
    await c.query(
      `UPDATE billing.invitations SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at <= now()`,
    );
  }

  return {
    audit: (event: AuditInput) => audit(pool, event),

    /** SR-01.2: the active internal user, role and permissions, fresh on every request. */
    async loadPrincipal(identity: VerifiedIdentity): Promise<Principal | null> {
      const result = await pool.query<{
        id: string;
        email: string;
        display_name: string;
        role: string;
        authz_version: number;
        permissions: string[];
      }>(
        `SELECT u.id, u.email, u.display_name, r.code AS role, u.authz_version,
                COALESCE(array_agg(p.code ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS permissions
           FROM billing.users u
           JOIN billing.user_roles ur ON ur.user_id = u.id
           JOIN billing.roles r ON r.id = ur.role_id AND r.active
           LEFT JOIN billing.role_permissions rp ON rp.role_id = r.id
           LEFT JOIN billing.permissions p ON p.id = rp.permission_id
          WHERE u.auth_subject = $1 AND u.status = 'ACTIVE'
          GROUP BY u.id, r.code`,
        [identity.subject],
      );
      const row = result.rows[0];
      if (row === undefined) return null;
      // Operational metadata only; throttled to one write per 5 minutes per user.
      await pool.query(
        `UPDATE billing.users SET last_seen_at = now()
          WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes')`,
        [row.id],
      );
      return {
        userId: row.id,
        role: row.role,
        email: row.email,
        displayName: row.display_name,
        authzVersion: row.authz_version,
        permissions: new Set(row.permissions),
        identity,
      };
    },

    async team(): Promise<{ members: MemberRow[]; invitations: InvitationRow[] }> {
      await expireStaleInvitations(pool);
      const members = await pool.query<MemberRow>(
        `${MEMBER_SELECT} ORDER BY lower(u.display_name), u.id`,
      );
      const invitations = await pool.query<InvitationRow>(
        `${INVITATION_SELECT} WHERE i.status = 'PENDING' ORDER BY i.created_at DESC, i.id`,
      );
      return { members: members.rows, invitations: invitations.rows };
    },

    async memberById(id: string): Promise<MemberRow> {
      return memberById(pool, id);
    },

    /** The newest PENDING or EXPIRED invitation for an email, if any (bootstrap resend). */
    async openInvitationFor(email: string): Promise<InvitationRow | undefined> {
      await expireStaleInvitations(pool);
      const result = await pool.query<InvitationRow>(
        `${INVITATION_SELECT} WHERE lower(i.email) = $1 AND i.status IN ('PENDING', 'EXPIRED')
          ORDER BY i.created_at DESC LIMIT 1`,
        [email],
      );
      return result.rows[0];
    },

    async hasActiveAdmin(): Promise<boolean> {
      const r = await pool.query(
        `${MEMBER_SELECT} WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE' LIMIT 1`,
      );
      return (r.rowCount ?? 0) > 0;
    },

    async invitationById(id: string): Promise<InvitationRow> {
      const result = await pool.query<InvitationRow>(`${INVITATION_SELECT} WHERE i.id = $1`, [id]);
      const row = result.rows[0];
      if (row === undefined) throw new ApiError('NOT_FOUND');
      return row;
    },

    /** Records a PENDING invitation (admins only; D03 #7). The email is sent afterwards. */
    async createInvitation(input: {
      email: string;
      roleCode: RoleCodeDto;
      displayName?: string | undefined;
      invitedBy: string | null;
      requestId: string;
      /** Bootstrap only: refuse if an active administrator already exists. */
      onlyIfNoActiveAdmin?: boolean;
    }): Promise<InvitationRow> {
      return tx(async (c) => {
        await expireStaleInvitations(c);
        if (input.onlyIfNoActiveAdmin === true) {
          await c.query('SELECT pg_advisory_xact_lock($1)', [LAST_ADMIN_LOCK]);
          const admins = await c.query(
            `${MEMBER_SELECT} WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE'`,
          );
          if ((admins.rowCount ?? 0) > 0) {
            throw new ApiError('FORBIDDEN', {
              message:
                'An administrator already exists. Invite further people from the Team screen.',
            });
          }
        }
        const existing = await c.query(`SELECT 1 FROM billing.users WHERE lower(email) = $1`, [
          input.email,
        ]);
        if ((existing.rowCount ?? 0) > 0) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body.email',
                code: 'already_member',
                message: 'This person is already a member',
              },
            ],
          });
        }
        let row: InvitationRow;
        try {
          const inserted = await c.query<{ id: string }>(
            `INSERT INTO billing.invitations (email, display_name, role_id, invited_by, expires_at)
             SELECT $1, $2, r.id, $3, now() + make_interval(hours => $4) FROM billing.roles r WHERE r.code = $5
             RETURNING id`,
            [
              input.email,
              input.displayName ?? null,
              input.invitedBy,
              INVITATION_TTL_HOURS,
              input.roleCode,
            ],
          );
          const id = inserted.rows[0]?.id;
          if (id === undefined) throw new ApiError('VALIDATION_FAILED');
          row = (await c.query<InvitationRow>(`${INVITATION_SELECT} WHERE i.id = $1`, [id]))
            .rows[0] as InvitationRow;
        } catch (error) {
          if (isCheckViolation(error, '23505')) {
            throw new ApiError('VALIDATION_FAILED', {
              fields: [
                {
                  path: 'body.email',
                  code: 'already_invited',
                  message: 'This person already has a pending invitation',
                },
              ],
            });
          }
          throw error;
        }
        await audit(c, {
          actorId: input.invitedBy,
          action:
            input.onlyIfNoActiveAdmin === true
              ? 'team.admin_bootstrapped'
              : 'team.invitation_created',
          entityType: 'invitation',
          entityId: row.id,
          requestId: input.requestId,
          outcome: 'SUCCESS',
          summary: { email: row.email, role: row.role, expiresAt: row.expires_at.toISOString() },
        });
        return row;
      });
    },

    /** After the provider accepted the invitation email: remember its user id. */
    async markInvitationSent(
      id: string,
      providerRef: string,
      actorId: string | null,
      requestId: string,
    ): Promise<InvitationRow> {
      return tx(async (c) => {
        await c.query(
          `UPDATE billing.invitations SET provider_ref = $2 WHERE id = $1 AND status = 'PENDING'`,
          [id, providerRef],
        );
        await audit(c, {
          actorId,
          action: 'team.invitation_sent',
          entityType: 'invitation',
          entityId: id,
          requestId,
          outcome: 'SUCCESS',
        });
        return (await c.query<InvitationRow>(`${INVITATION_SELECT} WHERE i.id = $1`, [id]))
          .rows[0] as InvitationRow;
      });
    },

    async renewInvitation(
      id: string,
      actorId: string | null,
      requestId: string,
    ): Promise<InvitationRow> {
      return tx(async (c) => {
        await expireStaleInvitations(c);
        const renewed = await c.query(
          `UPDATE billing.invitations SET expires_at = now() + make_interval(hours => $2)
            WHERE id = $1 AND status IN ('PENDING', 'EXPIRED') AND NOT EXISTS (
              SELECT 1 FROM billing.invitations o WHERE o.id <> $1 AND o.status = 'PENDING'
                AND lower(o.email) = (SELECT lower(email) FROM billing.invitations WHERE id = $1))
            RETURNING id`,
          [id, INVITATION_TTL_HOURS],
        );
        if (renewed.rowCount === 0) throw new ApiError('INVITATION_UNAVAILABLE');
        await c.query(`UPDATE billing.invitations SET status = 'PENDING' WHERE id = $1`, [id]);
        await audit(c, {
          actorId,
          action: 'team.invitation_renewed',
          entityType: 'invitation',
          entityId: id,
          requestId,
          outcome: 'SUCCESS',
        });
        return (await c.query<InvitationRow>(`${INVITATION_SELECT} WHERE i.id = $1`, [id]))
          .rows[0] as InvitationRow;
      });
    },

    async revokeInvitation(id: string, actorId: string, requestId: string): Promise<InvitationRow> {
      return tx(async (c) => {
        const result = await c.query(
          `UPDATE billing.invitations SET status = 'REVOKED' WHERE id = $1 AND status = 'PENDING' RETURNING id`,
          [id],
        );
        if (result.rowCount === 0) throw new ApiError('INVITATION_UNAVAILABLE');
        await audit(c, {
          actorId,
          action: 'team.invitation_revoked',
          entityType: 'invitation',
          entityId: id,
          requestId,
          outcome: 'SUCCESS',
        });
        return (await c.query<InvitationRow>(`${INVITATION_SELECT} WHERE i.id = $1`, [id]))
          .rows[0] as InvitationRow;
      });
    },

    /**
     * SR-01.1: single use; the verified token's email must match a pending, unexpired
     * invitation (and its provider user, once known). Creates the internal user.
     */
    async acceptInvitation(
      identity: VerifiedIdentity,
      displayName: string | undefined,
      requestId: string,
    ): Promise<void> {
      const email = identity.email;
      if (email === null) throw new ApiError('INVITATION_UNAVAILABLE');
      await tx(async (c) => {
        await expireStaleInvitations(c);
        const found = await c.query<InvitationRow & { role_id: string }>(
          `SELECT i.*, r.code AS role FROM billing.invitations i JOIN billing.roles r ON r.id = i.role_id
            WHERE lower(i.email) = $1 AND i.status = 'PENDING' AND i.expires_at > now()
              AND (i.provider_ref IS NULL OR i.provider_ref = $2)
            FOR UPDATE OF i`,
          [identity.email, identity.subject],
        );
        const invitation = found.rows[0];
        const already = await c.query(
          `SELECT 1 FROM billing.users WHERE auth_subject = $1 OR lower(email) = $2`,
          [identity.subject, identity.email],
        );
        if (invitation === undefined || (already.rowCount ?? 0) > 0)
          throw new ApiError('INVITATION_UNAVAILABLE');
        const user = await c.query<{ id: string }>(
          `INSERT INTO billing.users (auth_subject, email, display_name) VALUES ($1, $2, $3) RETURNING id`,
          [
            identity.subject,
            identity.email,
            displayName ?? invitation.display_name ?? email.split('@')[0] ?? email,
          ],
        );
        const userId = user.rows[0]?.id as string;
        await c.query(`INSERT INTO billing.user_roles (user_id, role_id) VALUES ($1, $2)`, [
          userId,
          invitation.role_id,
        ]);
        await c.query(
          `UPDATE billing.invitations SET status = 'ACCEPTED', accepted_at = now(), accepted_user_id = $2 WHERE id = $1`,
          [invitation.id, userId],
        );
        await audit(c, {
          actorId: userId,
          action: 'team.invitation_accepted',
          entityType: 'invitation',
          entityId: invitation.id,
          requestId,
          outcome: 'SUCCESS',
          summary: { role: invitation.role },
        });
      });
    },

    async changeRole(input: {
      targetId: string;
      roleCode: RoleCodeDto;
      expectedAuthzVersion: number;
      actorId: string;
      requestId: string;
    }): Promise<MemberRow> {
      return tx(async (c) => {
        const target = await memberById(c, input.targetId, true);
        if (target.authz_version !== input.expectedAuthzVersion) {
          throw new ApiError('REVISION_CONFLICT', { latestRevision: target.authz_version });
        }
        if (target.role === input.roleCode) return target;
        if (input.roleCode !== 'ADMIN') await assertOtherActiveAdmin(c, target);
        await c.query(
          `UPDATE billing.user_roles SET role_id = (SELECT id FROM billing.roles WHERE code = $2),
                  assigned_by = $3, assigned_at = now() WHERE user_id = $1`,
          [target.id, input.roleCode, input.actorId],
        );
        await c.query(`UPDATE billing.users SET authz_version = authz_version + 1 WHERE id = $1`, [
          target.id,
        ]);
        await audit(c, {
          actorId: input.actorId,
          action: 'team.role_changed',
          entityType: 'user',
          entityId: target.id,
          requestId: input.requestId,
          outcome: 'SUCCESS',
          summary: { from: target.role, to: input.roleCode },
        });
        return memberById(c, target.id);
      });
    },

    async setStatus(input: {
      targetId: string;
      status: 'ACTIVE' | 'DISABLED';
      actorId: string;
      reason?: string;
      requestId: string;
    }): Promise<MemberRow> {
      return tx(async (c) => {
        const target = await memberById(c, input.targetId, true);
        if (input.status === 'DISABLED' && target.id === input.actorId) {
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'params.userId',
                code: 'cannot_deactivate_self',
                message: 'You cannot deactivate yourself',
              },
            ],
          });
        }
        if (target.status === input.status) return target;
        if (input.status === 'DISABLED') await assertOtherActiveAdmin(c, target);
        await c.query(
          `UPDATE billing.users SET status = $2, disabled_at = CASE WHEN $2::varchar = 'DISABLED' THEN now() END,
                  authz_version = authz_version + 1 WHERE id = $1`,
          [target.id, input.status],
        );
        await audit(c, {
          actorId: input.actorId,
          action: input.status === 'DISABLED' ? 'team.user_deactivated' : 'team.user_reactivated',
          entityType: 'user',
          entityId: target.id,
          requestId: input.requestId,
          outcome: 'SUCCESS',
          summary: input.reason === undefined ? {} : { reason: input.reason },
        });
        return memberById(c, target.id);
      });
    },

    /** Newest first; keyset pagination on (event_at, id). */
    async auditPage(input: {
      limit: number;
      after?: { eventAt: string; id: string } | undefined;
      action?: string | undefined;
      outcome?: string | undefined;
      from?: string | undefined;
      to?: string | undefined;
    }): Promise<{
      rows: z.input<typeof AuditEvent>[];
      more: boolean;
      lastPosition?: { eventAt: string; id: string };
    }> {
      const result = await pool.query<{
        id: string;
        event_at: Date;
        actor_id: string | null;
        actor_name: string | null;
        actor_email: string | null;
        actor_kind: 'USER' | 'SYSTEM' | 'ANONYMOUS';
        action: string;
        entity_type: string;
        entity_id: string | null;
        outcome: 'SUCCESS' | 'DENIED' | 'FAILED';
        request_id: string;
        summary: Record<string, unknown>;
        event_exact: string;
      }>(
        // event_exact keeps microseconds for the cursor (JS Dates only hold milliseconds,
        // which would skip events within the same millisecond).
        `SELECT a.id, a.event_at, to_char(a.event_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS event_exact,
                a.actor_id, u.display_name AS actor_name, u.email AS actor_email, a.actor_kind,
                a.action, a.entity_type, a.entity_id, a.outcome, a.request_id, a.summary
           FROM billing.audit_logs a LEFT JOIN billing.users u ON u.id = a.actor_id
          WHERE ($1::timestamptz IS NULL OR (a.event_at, a.id) < ($1::timestamptz, $2::uuid))
            AND ($3::text IS NULL OR a.action = $3)
            AND ($4::text IS NULL OR a.outcome = $4)
            AND ($5::date IS NULL OR a.event_at >= $5::date)
            AND ($6::date IS NULL OR a.event_at < $6::date + 1)
          ORDER BY a.event_at DESC, a.id DESC
          LIMIT $7`,
        [
          input.after?.eventAt ?? null,
          input.after?.id ?? null,
          input.action ?? null,
          input.outcome ?? null,
          input.from ?? null,
          input.to ?? null,
          input.limit + 1,
        ],
      );
      const rows = result.rows.slice(0, input.limit).map((r) => ({
        id: r.id,
        eventAt: r.event_at.toISOString(),
        actor:
          r.actor_id === null
            ? null
            : { id: r.actor_id, displayName: r.actor_name ?? '', email: r.actor_email ?? '' },
        actorKind: r.actor_kind,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        outcome: r.outcome,
        requestId: r.request_id,
        summary: r.summary,
      }));
      const lastRaw = result.rows[Math.min(input.limit, result.rows.length) - 1];
      return {
        rows,
        more: result.rows.length > input.limit,
        ...(lastRaw === undefined
          ? {}
          : { lastPosition: { eventAt: lastRaw.event_exact, id: lastRaw.id } }),
      };
    },
  };
}

export type IdentityRepository = ReturnType<typeof createIdentityRepository>;
