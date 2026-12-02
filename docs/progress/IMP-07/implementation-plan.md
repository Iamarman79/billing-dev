# IMP-07: Implementation plan

| Field      | Value                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-07. Sprint 2 (E02), 3 days estimated                                                                      |
| Work       | "Implement login/invite/recovery, team and audit views; logout clears query/cache; record-scoped navigation." |
| Depends on | IMP-04, IMP-06                                                                                                |
| Acceptance | "S-01/02/15/16 permission tests; deactivated user denied even with old token. SR-01,10; AT-01/21."            |

## Scope

- **Supabase Auth client:** publishable key only, sessionStorage, implicit flow for
  invitation links.
- **Session model:** loading, signed out, needs MFA, signed in. Role and permissions come
  from `/me`; sign-out clears the provider session and the TanStack Query cache.
- **S-01 Sign in:** email and password; generic failures.
- **`/mfa`:** TOTP enrolment (QR code and key) or verification.
- **S-02 Invite:** name and a password of 12+ characters, then accept.
- **S-02 Recover:** no account enumeration; set a new password from the email link.
- **Re-authentication dialog** (D03 #9): password plus authenticator code, then retry
  the action.
- **S-15 Team:** members, invitations, invite, role change, deactivate/reactivate, MFA
  reset, resend/revoke.
- **S-16 Activity:** filters and keyset "Load more".
- **Dev-only test users** stay for screen testing (removed from production bundles).
