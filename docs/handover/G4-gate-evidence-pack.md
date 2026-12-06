# G4 gate evidence pack (P0): DRAFT for the product/finance decision

_IMP-25. Prepared 2026-12-03 by engineering. This is **not** the gate decision: product
and finance sign below._

**G4 definition (IMP-007):** "P0 features and P0 verification evidence complete for
approved sandbox scenarios; any unmet legally required or operationally necessary
credit/IRP requirement prevents live issuance." G4 is staging acceptance, **not**
authorization for live financial use.

## Engineering recommendation

**G4 not met yet: hold.** The P0 features are built and pass automated tests locally.
But:

1. there is **no staging environment** (IMP-05 is blocked on provider accounts), and G4
   is defined as staging acceptance;
2. the finance rules behind several P0 tests are **placeholders** (D01/D02);
3. no person has run the **manual walkthrough** yet.

When those are resolved, the decision is expected to be **"G4 met: sandbox only"**. Live
issuance stays blocked until credit notes (IMP-26/27, if finance makes them mandatory),
real IRP (if applicable) and the G7 production gates.

## Acceptance tests targeted at G4

Environment for every row: **local** (PostgreSQL 17 on 127.0.0.1, synthetic data). None
have run in staging.

| AT  | Focus                                | Automated evidence (local)                                                           | Status                                       | Owner |
| --- | ------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------- | ----- |
| 01  | Identity/RBAC                        | `apps/api/test/integration/identity.test.ts`; security sweep; `e2e/identity.spec.ts` | Pass (local); manual sign-in test pending    | Q/E   |
| 02  | Versioned settings, frozen PDF       | settings-directory suite; lifecycle "freezes the branding version"; PDF worker suite | Pass (local); PDF inspection pending         | F/Q   |
| 03  | Master data, draft isolation         | settings-directory and invoices suites                                               | Pass (local)                                 | Q     |
| 04  | Draft validation, server totals      | invoices suite; billing-engine unit tests                                            | Pass (local)                                 | Q/E   |
| 05  | GST, discount and rounding fixtures  | billing-engine and tax-engine unit tests                                             | Pass (local); **fixtures await D01**         | F/E   |
| 06  | Non-GST/export eligibility           | tax-engine unit tests                                                                | Pass (local); **rules await D01**            | F/Q   |
| 07  | Conditional IRP reserve/recover      | lifecycle e-invoicing test; worker IRP suite (**mock IRP**)                          | Pass against mock only; real IRP not built   | F/E/Q |
| 08  | FX snapshot, currency scale          | billing-engine unit tests; invoices suite                                            | Pass (local); **rates policy D01**           | F/E   |
| 09  | Approval, exact revision             | lifecycle "maker-checker", "stale approvals fail"                                    | Pass (local)                                 | Q/F   |
| 10  | Issue race, key replay, cancellation | lifecycle concurrency tests; idempotency suite                                       | Pass (local); **24h window placeholder D02** | E/Q   |
| 11  | Multipage PDF, private URL, retry    | worker PDF suite; lifecycle "documents"                                              | Pass (local); human PDF check pending        | Q/F   |
| 12  | Allocation caps, concurrent posts    | payments "never over-allocates", "concurrent allocations"                            | Pass (local)                                 | E/F   |
| 13  | Full reversal and replay             | payments "spec fixture"; P0 journey                                                  | Pass (local)                                 | E/F   |
| 20  | As-of reports subset (dashboard)     | payments "dashboard reconciles"; P0 journey dashboard deltas                         | Pass (local)                                 | F/Q   |
| 21  | Audit coverage, immutability         | lifecycle audit trail; payments "ledger immutable"; P0 journey audit                 | Pass (local)                                 | E/Q   |
| 22  | Auth bypass, uploads, injection, MFA | `security-smoke.test.ts` (every route); branding logo checks; identity MFA tests     | Pass (local); independent review at G7       | Q/E   |

Latest full run (2026-12-03, `pnpm ci:local`): unit 333/333, integration 201/201,
browser 93 passed / 3 skipped, production build 2/2, secret scan clean, audit clean.
Restore rehearsal (`pnpm db:backup:check`) passed on the local database.

## Defect and gap triage

| #   | Item                                                      | Severity for G4                    | Proposed action                                                    |
| --- | --------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| 1   | No staging environment                                    | **Blocks G4**                      | Create provider accounts (IMP-05), deploy, re-run                  |
| 2   | D01 tax/rounding fixtures unapproved                      | Blocks live; sandbox OK            | Finance review of the fixtures                                     |
| 3   | D02 cancellation window, back-dating, partial reversal    | Blocks live; sandbox OK            | Finance decision                                                   |
| 4   | Real IRP provider not chosen or built                     | Blocks live **if** IRP applies     | Finance: confirm applicability by turnover                         |
| 5   | No screens for tax rules, LUTs, exchange rates            | Blocks live (rules come from seed) | Add a task before UAT                                              |
| 6   | Manual walkthrough and screen-reader pass not done        | Blocks G4                          | Run the [training draft](../guides/P0-training-draft.md) checklist |
| 7   | VIEWER cannot see payments                                | Product question                   | Decide; a migration is needed if yes                               |
| 8   | Mandatory migration and grants reviews pending (M01–M03a) | Blocks G4 sign-off                 | Engineering lead review                                            |

## Pilot baseline measures (to capture during the sandbox walkthrough)

All of these can be computed from timestamps already stored (audit log, lifecycle events,
payments), so no extra tracking is needed:

| Measure                    | Source                                                    |
| -------------------------- | --------------------------------------------------------- |
| Time to complete a draft   | `invoice.draft_created` → `invoice.submitted` (audit log) |
| Approval turnaround        | `invoice.submitted` → `invoice.approved`/returned         |
| Returns per invoice        | count of `returned` lifecycle events                      |
| Issue → PDF ready          | `invoice.issued` → document `READY` time                  |
| Payment posting delay      | `payment_date` → `payments.created_at`                    |
| Failed jobs needing review | jobs in `REVIEW`                                          |

## Decision (to be completed by product and finance)

| Field                                       | Value |
| ------------------------------------------- | ----- |
| Decision (met / met sandbox-only / not met) |       |
| Conditions and exceptions                   |       |
| Product owner, date                         |       |
| Finance owner, date                         |       |
| QA, date                                    |       |
