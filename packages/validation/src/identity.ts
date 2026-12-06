import { z } from 'zod';
import { contracts } from './registry.js';

/**
 * Identity, team and audit DTOs (IMP-06/07; SR-01, SR-10; BSD-006 §24 InviteInput /
 * RoleUpdate). Role codes and permission codes are the immutable seeds of M01b.
 */
export const ROLE_CODES = ['ADMIN', 'FINANCE', 'STAFF', 'VIEWER'] as const;
export const RoleCode = z.enum(ROLE_CODES);
export type RoleCodeDto = z.infer<typeof RoleCode>;

/** Roles that must use MFA (D03 #5). */
export const MFA_REQUIRED_ROLES: readonly RoleCodeDto[] = ['ADMIN', 'FINANCE'];

/** Minutes after the last sign-in before risky actions require re-authentication (D03 #9). */
export const REAUTH_MAX_AGE_MINUTES = 60;

const email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((v) => v.toLowerCase());
const displayName = z.string().trim().min(1).max(200);

export const Me = z
  .strictObject({
    user: z.strictObject({ id: z.uuid(), email: z.string(), displayName: z.string() }),
    role: RoleCode,
    permissions: z.array(z.string()),
    mfa: z.strictObject({
      /** The role requires MFA (D03 #5). */
      required: z.boolean(),
      /** This session was verified with a second factor (aal2). */
      verified: z.boolean(),
    }),
    /** UTC time of the last authentication (password or MFA) in this session. */
    authenticatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Me', description: 'The signed-in user, role and session state.' });

export const AcceptInvitationInput = z
  .strictObject({ displayName: displayName.optional() })
  .register(contracts, {
    id: 'AcceptInvitationInput',
    description: 'Without a name, the name on the invitation (or the email) is used.',
  });

export const InviteInput = z
  .strictObject({ email, roleCode: RoleCode, displayName: displayName.optional() })
  .register(contracts, { id: 'InviteInput', description: 'Admins only (D03 #7).' });

export const RoleUpdate = z
  .strictObject({ roleCode: RoleCode, expectedAuthzVersion: z.int().min(1) })
  .register(contracts, { id: 'RoleUpdate' });

export const DeactivateInput = z
  .strictObject({ reason: z.string().trim().min(3).max(500) })
  .register(contracts, { id: 'DeactivateInput' });

export const TeamMember = z
  .strictObject({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string(),
    role: RoleCode,
    status: z.enum(['ACTIVE', 'DISABLED']),
    authzVersion: z.int(),
    createdAt: z.iso.datetime(),
    lastSeenAt: z.iso.datetime().nullable(),
  })
  .register(contracts, { id: 'TeamMember' });

export const Invitation = z
  .strictObject({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string().nullable(),
    role: RoleCode,
    status: z.enum(['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED']),
    /** False if the identity provider has not (yet) sent the invitation email. */
    sent: z.boolean(),
    expiresAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Invitation' });

export const Team = z
  .strictObject({ members: z.array(TeamMember), invitations: z.array(Invitation) })
  .register(contracts, { id: 'Team' });

export const AuditEvent = z
  .strictObject({
    id: z.uuid(),
    eventAt: z.iso.datetime(),
    actor: z.strictObject({ id: z.uuid(), displayName: z.string(), email: z.string() }).nullable(),
    actorKind: z.enum(['USER', 'SYSTEM', 'ANONYMOUS']),
    action: z.string(),
    entityType: z.string(),
    entityId: z.uuid().nullable(),
    outcome: z.enum(['SUCCESS', 'DENIED', 'FAILED']),
    requestId: z.uuid(),
    summary: z.record(z.string(), z.unknown()),
  })
  .register(contracts, { id: 'AuditEvent' });

export const AuditQuery = z
  .strictObject({
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
    action: z
      .string()
      .regex(/^[a-z_.]{1,100}$/)
      .optional(),
    outcome: z.enum(['SUCCESS', 'DENIED', 'FAILED']).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .register(contracts, { id: 'AuditQuery' });
