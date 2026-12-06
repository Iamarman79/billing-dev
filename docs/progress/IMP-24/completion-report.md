# IMP-24: P0 integration, race, security and accessibility smoke; restore rehearsal

**Status: Partially implemented, verified locally, awaiting review.** _Not Done._ Not
committed (branch `feature/imp-21-payments`).

**Acceptance (IMP-007 §20, Sprint 5):** "P0 integration, race, security, a11y smoke,
restore rehearsal". Everything that can run locally is built and passing. The staging
parts are blocked on provider accounts (IMP-05), listed below.

## Built

| Part                     | What it proves                                                                                                                                                                                                                                                                                                                                                                                                    | Where                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| P0 journey (integration) | Draft → submit → approve (another person) → issue → ₹5,000 part payment (PARTIALLY_PAID) → ₹6,800 (PAID) → overpayment refused → reversal (back to ₹6,800 due) → the dashboard moves by exactly +₹11,800 billed and +₹5,000 collected → every step is audited.                                                                                                                                                    | `apps/api/test/integration/lifecycle.test.ts` (last test)                                     |
| Production route wiring  | `registerApiRoutes` (new `apps/api/src/routes.ts`) is now the only place modules are mounted. `server.ts`, the lifecycle suite and the security sweep all use it, so tests exercise exactly what ships.                                                                                                                                                                                                           | `apps/api/src/routes.ts`                                                                      |
| Security sweep           | Records **every** route the server mounts (more than 60) and checks: anonymous → 401 everywhere; forged-key, expired, wrong-audience, anonymous-session and garbage tokens → 401; a VIEWER gets 403 on every write except two justified ones; junk input never produces a 500; error bodies are always the envelope and never echo SQL, stack traces or the input. The public file route rejects tampered tokens. | `apps/api/test/integration/security-smoke.test.ts`                                            |
| Race tests (existing)    | Concurrent issue (one number), concurrent issue of different invoices (no reuse), concurrent allocations (no overpayment), idempotent replays, job claims (SKIP LOCKED, fencing). Re-run as part of the suite.                                                                                                                                                                                                    | lifecycle, payments, idempotency and jobs suites                                              |
| Accessibility smoke      | Payments list and detail are axe-clean (WCAG 2.2 AA tags); the reversal button is disabled until a reason is given; the duplicate warning shows; a viewer is refused payments (menu hidden, direct link → Access denied); no sideways scroll at 320px; the dashboard shows "Not available", never ₹0, when figures can't load. Both viewports.                                                                    | `apps/web/e2e/payments.spec.ts`                                                               |
| Restore rehearsal        | `pnpm db:backup:check`: `pg_dump -Fc` of the local database to `.local/backups` (git-ignored, mode 0600) → restore into a throwaway database → no pending migrations, row counts equal for 10 key tables, no negative invoice balance, no over-allocated payment, every issued invoice has a number and a snapshot, snapshot totals add up → copy dropped.                                                        | `database/src/cli.ts` (`backup-check`), [runbook](../../runbooks/backup-restore-rehearsal.md) |

The two VIEWER writes allowed by design are `POST /invitations/accept` (accepting their
own invitation) and `POST /documents/:id/link` (a 5-minute download link, which is a
read). The test fails if either route disappears or if any other write stops returning 403.

## Evidence (2026-12-03, this machine)

- `pnpm db:backup:check` on the local `billing_dev` database: **passed** (10 tables
  match, invariants hold). Backup kept; copy dropped.
- `pnpm ci:local`: unit **333/333**; integration **201/201** (database 99, worker 10,
  API 92); browser **93 passed, 3 skipped**; production build and CSP **2/2**; bundle
  guard passed.
  - The first run stopped at the secret scan: a synthetic test secret in the new security
    test lacked its `gitleaks:allow` marker. After the fix: secret scan clean, lint and
    format clean, dependency audit "No known vulnerabilities found", and the security
    test re-run 5/5.

## Found while building

| Finding                                                                                                               | Outcome                                                                                                |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Tests mounted hand-picked route modules, so a module missing from `server.ts` would not have been caught.             | Fixed: one shared `registerApiRoutes`.                                                                 |
| The web permission fixture and the database agree that VIEWER has no `payment.read`. My first test assumed otherwise. | No code change; the test now asserts the denial. Product may want viewers to see payments (see below). |

## Not done (blocked or needs people)

- **Staging smoke and staging restore drill:** no staging environment (IMP-05 is blocked
  on provider accounts). The local rehearsal proves the procedure, not the provider's
  point-in-time recovery.
- **Manual screen-reader pass** (UXD §14 asks for axe _plus_ manual testing): needs a
  person with VoiceOver/NVDA.
- **Load and performance:** scheduled for IMP-36.
- **Independent security review:** the sweep is automated evidence, not a review.

## Review needed

- Engineering: `routes.ts` refactor; the VIEWER allow-list.
- Product: should VIEWER get `payment.read`? It would need a new migration (role grants)
  and a fixture change.
