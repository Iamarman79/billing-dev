# IMP-06: Implementation plan

| Field      | Value                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-06. Sprint 2 (E02), 3 days estimated                                                                              |
| Work       | "Complete M01b identity, RBAC, invitations, scopes and audit; create Supabase Auth adapter and admin bootstrap."      |
| Depends on | IMP-02, IMP-03 (both implemented, awaiting review). The user authorized proceeding on 2026-12-02.                     |
| Acceptance | "Invite-only; active-role check on each call, MFA for privileged actions; protect last admin. SR-01,10; AT-01/21/22." |
| Decisions  | [D03](../../decisions/D03-identity-access-decisions.md), recorded 2026-12-02                                          |

## Scope

- **M01b identity part.**
  - Tables: `roles`, `permissions`, `role_permissions`, `users`, `user_roles` (one role
    per user), `invitations` (one pending per email) and `audit_logs` (append-only by
    grant and trigger).
  - Role and permission seeds (SRS-005 matrix + D03).
  - A database last-admin guard.
  - Explicit grants and manifest.
- **Supabase Auth adapter:**
  - ES256 JWT verification against the project's JWKS (issuer, audience, expiry, UUID
    subject, not anonymous, no HS256 or `none`);
  - an identity-provider admin interface (invite, block/unblock, MFA reset) with
    GoTrueAdminApi.
- **Authentication pipeline.** Verify the token, then load the ACTIVE user and their
  permissions **from the database on every request**. Then enforce:
  - `MFA_REQUIRED` for ADMIN and FINANCE (D03 #5);
  - `REAUTHENTICATION_REQUIRED` for team changes when the last sign-in is over 60
    minutes old (D03 #9).
- **API:**
  - `GET /me`
  - `POST /invitations/accept`
  - `GET /team`
  - invitations: create, resend, revoke
  - members: role change (optimistic concurrency), deactivate/reactivate, MFA reset
    (another admin only)
  - `GET /audit-logs` (admins only, cursor pagination)

  Denials of privileged routes are audited.

- **Admin bootstrap CLI** (`pnpm admin:bootstrap`). It refuses once an admin is active,
  and renews and resends an open admin invitation if run again.

## Out of scope

- **Client scopes:** D03 #3 makes all clients visible to every role, so the
  `user_client_scopes` table is not created.
- **Company, registration and currency masters** (rest of M01b): IMP-08.
- **Maker-checker enforcement** (D03 #4): IMP-17. The permission model is ready for it.
