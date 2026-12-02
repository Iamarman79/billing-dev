# IMP-06: Testing report

| Field       | Value                                                                                                                                                                                                                                                            |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date        | 2026-12-02                                                                                                                                                                                                                                                       |
| Environment | macOS arm64; Node 26.14.0; PostgreSQL 17.12; real Supabase project (`billing-dev`) for the live check                                                                                                                                                            |
| Evidence    | [`evidence/ci-local-2026-12-02.txt`](evidence/ci-local-2026-12-02.txt), [`evidence/api-identity-integration-tests.txt`](evidence/api-identity-integration-tests.txt), [`evidence/db-identity-integration-tests.txt`](evidence/db-identity-integration-tests.txt) |

## Results

| Suite                                                             | Result                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm ci:local` (final run)                                       | **ALL CI CHECKS PASSED**: 224 unit and contract tests, 76 integration, 49 browser, gitleaks clean, audit clean.                                                                                                                                                                                                    |
| Database identity (real PostgreSQL, runtime identities), 12 tests | PASS. Seeds and role matrix; runtime can't change roles or permissions; no DELETE; case-insensitive unique email; one role per user; last-admin trigger (blocks removing the only admin, allows ordinary updates before any admin exists); one pending invitation per email; audit append-only even for the owner. |
| Token verifier (real ES256), 11 tests                             | PASS. Valid; expired, wrong issuer, wrong audience, non-authenticated role, anonymous, non-UUID subject, another key, HS256, `alg: none`, tampered payload all rejected; JWKS outage → error (503).                                                                                                                |
| API identity end-to-end (real DB + tokens), 22 tests              | PASS. See the acceptance mapping below.                                                                                                                                                                                                                                                                            |
| API config, 6 tests                                               | PASS. Including dashboard link rejected, publishable key rejected as secret, https required.                                                                                                                                                                                                                       |
| **Live check against the real Supabase project**                  | PASS. The real ES256 token was verified through the remote JWKS; 401 before invitation; acceptance → 200 STAFF; synthetic user deleted afterwards. No emails were sent.                                                                                                                                            |

## Acceptance mapping

| Clause                         | Evidence                                                                                                                                                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invite-only                    | Sign-up disabled in Supabase (verified). Uninvited verified identities get 401 / `INVITATION_UNAVAILABLE`. Invitations are single use, email- and account-bound, expire after 72 hours, and can be revoked. Bootstrap only while no admin is active. |
| Active-role check on each call | Principal loaded from the DB per request. **A deactivated user's still-valid token gets 401 immediately (AT-01).** A role change applies on the next request (a promoted user is immediately subject to MFA).                                        |
| MFA for privileged actions     | ADMIN/FINANCE without `aal2` get `MFA_REQUIRED` everywhere except `/me`.                                                                                                                                                                             |
| Protect last admin             | API 409 `LAST_ADMIN_PROTECTED` for demotion and deactivation; can't deactivate yourself; DB trigger backstop (tested with direct SQL).                                                                                                               |
| SR-10 / AT-21 audit            | Every team action, plus failed provider calls and access denials, is recorded with actor, entity, request ID and outcome. Admin-only read, paged without gaps, filterable. Append-only at the DB level.                                              |
| AT-22 security                 | Forgery and tampering rejected; no secrets in responses or logs; least-privilege grants matched to the manifest.                                                                                                                                     |

## Not run

- Real invitation and recovery **emails** (none sent by tests). The first real email
  will be the admin bootstrap, which you run yourself.
- Real MFA enrolment with an authenticator app (manual; see the guide).
- CI on GitHub (no repository).
