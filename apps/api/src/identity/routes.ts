import type { Logger } from '@billing/shared';
import {
  AcceptInvitationInput,
  AuditEvent,
  AuditQuery,
  DeactivateInput,
  Invitation,
  InviteInput,
  MFA_REQUIRED_ROLES,
  Me,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  REAUTH_MAX_AGE_MINUTES,
  RoleUpdate,
  Team,
  TeamMember,
  dataEnvelope,
  listEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { identityOf, principalOf, requirePermission, requireRecentAuth } from '../http/auth.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import type { IdentityProviderAdmin } from './identity-provider.js';
import { type IdentityRepository, toInvitation, toMember } from './repository.js';

export interface IdentityRouteDeps {
  readonly repo: IdentityRepository;
  /** Absent when no provider secret is configured: team actions needing it return 503. */
  readonly idp: IdentityProviderAdmin | undefined;
  readonly logger: Logger;
  readonly cursorSecret: string;
  /** Where invitation links land, e.g. https://app.example/invite. */
  readonly inviteRedirectUrl: string;
  readonly now?: () => Date;
}

const UserIdParams = z.strictObject({ userId: z.uuid() });
const InvitationIdParams = z.strictObject({ invitationId: z.uuid() });

const requestIdOf = (res: Response) => String(res.locals.requestId);

/** Identity, team and audit endpoints (IMP-06; SR-01, SR-10; D03). */
export function registerIdentityRoutes(router: Router, deps: IdentityRouteDeps): void {
  const { repo, logger } = deps;

  /** Permission check that also audits the refusal (SR-10.1 "failed privileged actions"). */
  const guard = (permission: string) =>
    requirePermission(permission, (res) => {
      const principal = principalOf(res);
      void repo
        .audit({
          actorId: principal.userId,
          action: 'access.denied',
          entityType: 'permission',
          requestId: requestIdOf(res),
          outcome: 'DENIED',
          summary: { permission, role: principal.role },
        })
        .catch(() => {
          logger.error('audit write failed', { requestId: requestIdOf(res) });
        });
    });
  const recent = requireRecentAuth(REAUTH_MAX_AGE_MINUTES, deps.now);

  const requireIdp = (): IdentityProviderAdmin => {
    if (deps.idp === undefined)
      throw new ApiError('UNAVAILABLE', { message: 'Team management is not configured.' });
    return deps.idp;
  };

  /** Provider call after commit; failures are audited and reported, never hidden. */
  async function provider<T>(
    res: Response,
    action: string,
    entity: { type: string; id: string },
    call: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await call();
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : 'UNKNOWN';
      logger.warn('identity provider call failed', { requestId: requestIdOf(res), action, code });
      await repo.audit({
        actorId: principalOf(res).userId,
        action,
        entityType: entity.type,
        entityId: entity.id,
        requestId: requestIdOf(res),
        outcome: 'FAILED',
        summary: { providerError: code },
      });
      return undefined;
    }
  }

  // ---- Who am I (reachable before MFA so the client learns it is required) ----------
  router.get('/me', (_req, res) => {
    const principal = principalOf(res);
    const identity = identityOf(res);
    sendContract(res, logger, dataEnvelope(Me), {
      data: {
        user: {
          id: principal.userId,
          email: principal.email ?? '',
          displayName: principal.displayName ?? '',
        },
        role: principal.role as z.infer<typeof Me>['role'],
        permissions: [...principal.permissions].sort(),
        mfa: {
          required: MFA_REQUIRED_ROLES.includes(principal.role as z.infer<typeof Me>['role']),
          verified: identity.aal === 'aal2',
        },
        authenticatedAt: identity.authenticatedAt.toISOString(),
      },
      requestId: requestIdOf(res),
    });
  });

  // ---- Accept invitation (verified identity, not yet an internal user) -------------
  router.post('/invitations/accept', async (req, res) => {
    const body = parseRequest(AcceptInvitationInput, 'body', req.body);
    const identity = identityOf(res);
    await repo.acceptInvitation(identity, body.displayName, requestIdOf(res));
    const principal = await repo.loadPrincipal(identity);
    if (principal === null) throw new ApiError('INVITATION_UNAVAILABLE');
    sendContract(res, logger, dataEnvelope(Me), {
      data: {
        user: {
          id: principal.userId,
          email: principal.email ?? '',
          displayName: principal.displayName ?? '',
        },
        role: principal.role as z.infer<typeof Me>['role'],
        permissions: [...principal.permissions].sort(),
        mfa: {
          required: MFA_REQUIRED_ROLES.includes(principal.role as z.infer<typeof Me>['role']),
          verified: identity.aal === 'aal2',
        },
        authenticatedAt: identity.authenticatedAt.toISOString(),
      },
      requestId: requestIdOf(res),
    });
  });

  // ---- Team (admins only; changes need a recent sign-in) ------------------------------
  router.get('/team', guard('team.manage'), async (_req, res) => {
    const team = await repo.team();
    sendContract(res, logger, dataEnvelope(Team), {
      data: {
        members: team.members.map(toMember),
        invitations: team.invitations.map(toInvitation),
      },
      requestId: requestIdOf(res),
    });
  });

  router.post('/team/invitations', guard('team.manage'), recent, async (req, res) => {
    const body = parseRequest(InviteInput, 'body', req.body);
    const idp = requireIdp();
    const actor = principalOf(res);
    let invitation = await repo.createInvitation({
      email: body.email,
      roleCode: body.roleCode,
      displayName: body.displayName,
      invitedBy: actor.userId,
      requestId: requestIdOf(res),
    });
    const sent = await provider(
      res,
      'team.invitation_send_failed',
      { type: 'invitation', id: invitation.id },
      () =>
        idp.inviteUser(invitation.email, {
          redirectTo: deps.inviteRedirectUrl,
          ...(invitation.display_name === null ? {} : { displayName: invitation.display_name }),
        }),
    );
    if (sent !== undefined) {
      invitation = await repo.markInvitationSent(
        invitation.id,
        sent.providerUserId,
        actor.userId,
        requestIdOf(res),
      );
    }
    sendContract(
      res,
      logger,
      dataEnvelope(Invitation),
      { data: toInvitation(invitation), requestId: requestIdOf(res) },
      201,
    );
  });

  router.post(
    '/team/invitations/:invitationId/resend',
    guard('team.manage'),
    recent,
    async (req, res) => {
      const { invitationId } = parseRequest(InvitationIdParams, 'params', req.params);
      const idp = requireIdp();
      const actor = principalOf(res);
      let invitation = await repo.renewInvitation(invitationId, actor.userId, requestIdOf(res));
      const sent = await provider(
        res,
        'team.invitation_send_failed',
        { type: 'invitation', id: invitation.id },
        () =>
          idp.inviteUser(invitation.email, {
            redirectTo: deps.inviteRedirectUrl,
            ...(invitation.display_name === null ? {} : { displayName: invitation.display_name }),
          }),
      );
      if (sent !== undefined) {
        invitation = await repo.markInvitationSent(
          invitation.id,
          sent.providerUserId,
          actor.userId,
          requestIdOf(res),
        );
      }
      sendContract(res, logger, dataEnvelope(Invitation), {
        data: toInvitation(invitation),
        requestId: requestIdOf(res),
      });
    },
  );

  router.post(
    '/team/invitations/:invitationId/revoke',
    guard('team.manage'),
    recent,
    async (req, res) => {
      const { invitationId } = parseRequest(InvitationIdParams, 'params', req.params);
      const invitation = await repo.revokeInvitation(
        invitationId,
        principalOf(res).userId,
        requestIdOf(res),
      );
      sendContract(res, logger, dataEnvelope(Invitation), {
        data: toInvitation(invitation),
        requestId: requestIdOf(res),
      });
    },
  );

  router.patch('/team/members/:userId/role', guard('team.manage'), recent, async (req, res) => {
    const { userId } = parseRequest(UserIdParams, 'params', req.params);
    const body = parseRequest(RoleUpdate, 'body', req.body);
    const member = await repo.changeRole({
      targetId: userId,
      roleCode: body.roleCode,
      expectedAuthzVersion: body.expectedAuthzVersion,
      actorId: principalOf(res).userId,
      requestId: requestIdOf(res),
    });
    sendContract(res, logger, dataEnvelope(TeamMember), {
      data: toMember(member),
      requestId: requestIdOf(res),
    });
  });

  router.post(
    '/team/members/:userId/deactivate',
    guard('team.manage'),
    recent,
    async (req, res) => {
      const { userId } = parseRequest(UserIdParams, 'params', req.params);
      const body = parseRequest(DeactivateInput, 'body', req.body);
      // Access ends immediately: every request re-checks status in the database.
      const member = await repo.setStatus({
        targetId: userId,
        status: 'DISABLED',
        actorId: principalOf(res).userId,
        reason: body.reason,
        requestId: requestIdOf(res),
      });
      // Additionally stop sign-in and token refresh at the provider (best effort, audited).
      if (deps.idp !== undefined) {
        const idp = deps.idp;
        await provider(res, 'team.provider_block_failed', { type: 'user', id: member.id }, () =>
          idp.setBlocked(member.auth_subject, true),
        );
      }
      sendContract(res, logger, dataEnvelope(TeamMember), {
        data: toMember(member),
        requestId: requestIdOf(res),
      });
    },
  );

  router.post(
    '/team/members/:userId/reactivate',
    guard('team.manage'),
    recent,
    async (req, res) => {
      const { userId } = parseRequest(UserIdParams, 'params', req.params);
      const idp = requireIdp();
      const member = await repo.setStatus({
        targetId: userId,
        status: 'ACTIVE',
        actorId: principalOf(res).userId,
        requestId: requestIdOf(res),
      });
      await provider(res, 'team.provider_unblock_failed', { type: 'user', id: member.id }, () =>
        idp.setBlocked(member.auth_subject, false),
      );
      sendContract(res, logger, dataEnvelope(TeamMember), {
        data: toMember(member),
        requestId: requestIdOf(res),
      });
    },
  );

  router.post('/team/members/:userId/mfa-reset', guard('team.manage'), recent, async (req, res) => {
    const { userId } = parseRequest(UserIdParams, 'params', req.params);
    const idp = requireIdp();
    const actor = principalOf(res);
    if (userId === actor.userId) {
      // D03 #6: another administrator resets your MFA, never you yourself.
      throw new ApiError('VALIDATION_FAILED', {
        fields: [
          {
            path: 'params.userId',
            code: 'cannot_reset_own_mfa',
            message: 'Ask another administrator',
          },
        ],
      });
    }
    const member = await repo.memberById(userId);
    let removed: number;
    try {
      removed = await idp.resetMfa(member.auth_subject);
    } catch {
      await repo.audit({
        actorId: actor.userId,
        action: 'team.mfa_reset',
        entityType: 'user',
        entityId: member.id,
        requestId: requestIdOf(res),
        outcome: 'FAILED',
      });
      throw new ApiError('UNAVAILABLE', { retryAfterSeconds: 30 });
    }
    await repo.audit({
      actorId: actor.userId,
      action: 'team.mfa_reset',
      entityType: 'user',
      entityId: member.id,
      requestId: requestIdOf(res),
      outcome: 'SUCCESS',
      summary: { factorsRemoved: removed },
    });
    sendContract(res, logger, dataEnvelope(TeamMember), {
      data: toMember(member),
      requestId: requestIdOf(res),
    });
  });

  // ---- Audit log (admins only; D03 #8) ----------------------------------------------
  router.get('/audit-logs', guard('audit.read'), async (req, res) => {
    const query = parseRequest(AuditQuery, 'query', req.query);
    const limit = query.limit === undefined ? PAGE_LIMIT_DEFAULT : Number(query.limit);
    if (limit < 1 || limit > PAGE_LIMIT_MAX) {
      throw new ApiError('VALIDATION_FAILED', {
        fields: [
          {
            path: 'query.limit',
            code: 'too_big',
            message: `Must be between 1 and ${String(PAGE_LIMIT_MAX)}`,
          },
        ],
      });
    }
    const filters = {
      action: query.action,
      outcome: query.outcome,
      from: query.from,
      to: query.to,
    };
    let after: { eventAt: string; id: string } | undefined;
    if (query.cursor !== undefined) {
      const [eventAt, id] = decodeCursor(query.cursor, filters, deps.cursorSecret).after;
      if (typeof eventAt !== 'string' || typeof id !== 'string')
        throw new ApiError('VALIDATION_FAILED');
      after = { eventAt, id };
    }
    const page = await repo.auditPage({ limit, after, ...filters });
    const last = page.lastPosition;
    sendContract(res, logger, listEnvelope(AuditEvent), {
      data: page.rows,
      nextCursor:
        page.more && last !== undefined
          ? encodeCursor({ after: [last.eventAt, last.id] }, filters, deps.cursorSecret)
          : null,
      requestId: requestIdOf(res),
    });
  });
}
