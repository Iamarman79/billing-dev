# IMP-06: Implementation log

2026-12-02, on branch `feature/imp-06-07-identity`, which is based on commit `e2ea075`
(Sprint 1 + D03). Committed in `ca395c9`.

## Steps

1. Validated `.local/supabase.env` without printing secrets.
   - **Found and fixed:** `SUPABASE_URL` held the dashboard link, not the project API URL.
     It was corrected in place, and config validation now rejects dashboard links.
   - Confirmed: ES256 JWKS, sign-up disabled, email confirmation on, the secret key
     works, and the project had 0 users.
2. Recorded D03 and committed Sprint 1 (`e2ea075`) as authorized.
3. Wrote migration `20261203090000_m01b_identity_access_audit`, the grants manifest and
   12 database tests.
4. Added identity DTOs and 4 new error codes (`MFA_REQUIRED`,
   `REAUTHENTICATION_REQUIRED`, `LAST_ADMIN_PROTECTED`, `INVITATION_UNAVAILABLE`), and
   regenerated the OpenAPI file.
5. API:
   - a two-stage `requireAuth` (verify the token, then load the principal) with MFA and
     unprovisioned-path rules;
   - `requireRecentAuth`;
   - modules `identity/{token-verifier,identity-provider,repository,routes}.ts`;
   - server wiring that stays fail-closed without database + Supabase;
   - config `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `WEB_APP_URL`.
6. Tests:
   - 11 token-verifier unit tests (real ES256 keys);
   - 22 API integration tests (real PostgreSQL as `billing_api`, real tokens, fake
     provider admin);
   - config tests.
7. Ran a live check against the real Supabase project (no emails). A synthetic user was
   created, signed in with a password, verified through the real JWKS, refused until
   invited, then accepted. The user was then deleted.

## Issues found and fixed

| #   | Issue                                                                                                                                                               | Fix                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Dashboard URL in the Supabase file.                                                                                                                                 | Corrected; config now rejects it, with a clear message (tested).                                                                                  |
| 2   | The test fake returned a random provider user id, so acceptance was refused. This was actually correct: invitations are bound to the invited account.               | The fake mirrors Supabase (provider id = token `sub`). A new test covers "same email, different account".                                         |
| 3   | **Found by the live check:** the last-admin trigger fired on _any_ user update while no admin existed, so the first non-admin's `last_seen_at` update failed (500). | The trigger now acts only when an update _removes_ an active admin. Fixed before the migration reached any kept database; new test added.         |
| 4   | Audit cursors built from JS dates (milliseconds) could skip events within the same millisecond (DB stores microseconds).                                            | The cursor uses the exact database timestamp text.                                                                                                |
| 5   | **My live check ran its throwaway database on the local dev PostgreSQL server; role passwords are server-wide, so the local roles' passwords changed.**             | Restored with `pnpm db:up`. The test harness now **refuses** any server that hosts a non-test billing database (verified against the dev server). |
| 6   | Supabase's built-in mailer only delivers to members of the Supabase organization (2 emails/hour).                                                                   | The bootstrap CLI explains this when Supabase refuses an address. Documented in the guide.                                                        |
| 7   | Bootstrap couldn't resend an expired admin invitation, because no admin existed to resend from the UI.                                                              | Re-running the bootstrap renews and resends (only while no admin is active).                                                                      |
| 8   | Lint findings (unused interface, missing `cause`, redundant checks).                                                                                                | Fixed.                                                                                                                                            |
