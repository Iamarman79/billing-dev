# Project status

_Last updated: 2026-12-03. Source of truth for tasks: [TASKS.md](TASKS.md)._

## Summary

| Item           | Status                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Phase          | Sprint 2: Identity, settings & directory (E02); Sprint 1 committed (`e2ea075`); IMP-06 to IMP-10 committed (`ca395c9`)          |
| Gate           | **G0 (build-ready) not met**: IMP-01–05 implemented and verified locally; all await review; IMP-05 blocked on provider accounts |
| Overall health | On track for Sprint 1. No live data, environments or deployments exist.                                                         |
| Production use | **Not authorized.** No financial functionality exists.                                                                          |

## Sprint 1 progress

| Task   | Status                                                | Notes                                                                                                                                                                                                                       |
| ------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-01 | Implemented: verified locally, awaiting review        | Clean-copy install, build and start verified; 28/28 unit tests pass. [Report](docs/progress/IMP-01/completion-report.md)                                                                                                    |
| IMP-02 | Implemented: verified locally, awaiting review        | PostgreSQL 17 + Prisma 7.10.1; M01a private schema, 4 identities, grants manifest; 38/38 integration, 48/48 unit, smoke 11/11. Grants review mandatory. [Report](docs/progress/IMP-02/completion-report.md)                 |
| IMP-03 | Implemented: verified locally, awaiting review        | `@billing/validation` (Zod 4), `/api/v1` with fail-closed auth gate, error envelope, signed cursors, OpenAPI 3.1 + drift test; 25 contract tests. [Report](docs/progress/IMP-03/completion-report.md)                       |
| IMP-04 | Implemented: verified locally, awaiting review        | Tailwind tokens, shadcn-style components, app shell, S-01–17 gated placeholders, dev-only test users; 103 UI tests + 43 browser tests (axe, 320px keyboard). [Report](docs/progress/IMP-04/completion-report.md)            |
| IMP-05 | Implemented: verified locally; **blocked** (accounts) | CI workflow (5 jobs, SHA-pinned), gitleaks, environment separation (APP_ENV = DB marker), Render/Vercel staging config, spike. `pnpm ci:local` passes in a clean clone. [Report](docs/progress/IMP-05/completion-report.md) |

## Sprint 2 progress

| Task   | Status                                                                                             | Notes                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-06 | Implemented: verified locally, awaiting review                                                     | M01b identity/access/audit; Supabase ES256 verification; per-request active-user check; MFA (Admin/Finance); 60-minute re-auth; last-admin guard (API + DB); 22 API + 12 DB integration tests; live Supabase check passed. [Report](docs/progress/IMP-06/completion-report.md)                                                                                                |
| IMP-07 | Implemented: verified locally; manual sign-in test pending                                         | Sign in, MFA, invitation, recovery, Team, Activity; 111 UI + 49 browser tests. [Report](docs/progress/IMP-07/completion-report.md)                                                                                                                                                                                                                                            |
| IMP-08 | Implemented: verified locally, awaiting review; uploaded HTML/SVG templates added (LaTeX deferred) | Versioned company details (draft → immutable published), GST registrations (checksum, approve/retire, no overlaps), encrypted bank accounts (masked only), currencies, forward-only GST-safe numbering, readiness check, static-SVG logo, admin-uploaded HTML/SVG invoice templates (preview, activate, frozen at issue). [Report](docs/progress/IMP-08/completion-report.md) |
| IMP-09 | Implemented: verified locally, awaiting review                                                     | Clients, contacts, addresses, services, categories: search, keyset paging, duplicate warning, revisions, archive (no delete). [Report](docs/progress/IMP-09/completion-report.md)                                                                                                                                                                                             |
| IMP-10 | Implemented: verified locally; manual test pending                                                 | S-04 clients + details, S-05 services, S-17 company/tax/numbering, pickers; `ci:local` passes: 259 unit, 107 integration, 63 browser. [Report](docs/progress/IMP-10/completion-report.md)                                                                                                                                                                                     |

## Sprint 3 progress

| Task   | Status                                                          | Notes                                                                                                                                                                                                           |
| ------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-11 | Implemented: verified locally, awaiting review                  | M02a billing tables plus job queue and idempotency primitives. Committed `cd3b903`; migration not yet applied to the local dev database. [Report](docs/progress/IMP-11/completion-report.md)                    |
| IMP-12 | Implemented: verified locally; fixtures await finance approval  | Exact BigInt decimal engine: discounts, allocation, minor units (JPY), half-up per component, overflow; 16 tests incl. 500 random invoices. [Report](docs/progress/IMP-12/completion-report.md)                 |
| IMP-13 | Implemented: verified locally; rules await finance confirmation | GST split, non-GST, export/LUT, FX and effective-date guards with field paths; 16 tests. [Report](docs/progress/IMP-13/completion-report.md)                                                                    |
| IMP-14 | Implemented: verified locally, awaiting review                  | Draft API: create (idempotent), autosave with revisions, preview, submit validation, defaults; 10 API + 3 contract tests. `ci:local` passes. Not committed. [Report](docs/progress/IMP-14/completion-report.md) |
| IMP-15 | Implemented: verified locally; manual test pending              | Invoice list and editor: autosave with revisions, conflict recovery, server totals, 200-line cap, client/service pickers. [Report](docs/progress/IMP-15/completion-report.md)                                   |

## Sprint 4 progress

| Task   | Status                                                      | Notes                                                                                                                                                               |
| ------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-16 | Implemented: verified locally, awaiting review              | Approvals, events, number registry, frozen snapshots, IRP records; content frozen outside DRAFT. [Report](docs/progress/IMP-16/completion-report.md)                |
| IMP-17 | Implemented: verified locally; cancellation rule awaits D02 | Submit/return/approve (maker-checker)/reopen/issue/cancel; concurrent issue → one number. [Report](docs/progress/IMP-17/completion-report.md)                       |
| IMP-18 | Implemented: verified locally (mock IRP)                    | Worker leases, heartbeat, retries, review; IRP lookup-first reconciliation; job review API. Real IRP not built. [Report](docs/progress/IMP-18/completion-report.md) |
| IMP-19 | Implemented: verified locally; PDF inspection pending       | A4 PDFs from snapshots in isolated Chromium; private write-once storage; signed 5-minute downloads. [Report](docs/progress/IMP-19/completion-report.md)             |
| IMP-20 | Implemented: verified locally; manual test pending          | Review and detail screens; separate lifecycle/IRP/PDF states; issue confirmation; download. [Report](docs/progress/IMP-20/completion-report.md)                     |

## Sprint 5 progress

| Task   | Status                                                         | Notes                                                                                                                                                                          |
| ------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IMP-21 | Implemented: verified locally, awaiting review                 | Immutable payments, append-only allocations, full reversals; commit-time ledger checks. [Report](docs/progress/IMP-21/completion-report.md)                                    |
| IMP-22 | Implemented: verified locally; manual test pending             | Record, apply and reverse payments. [Report](docs/progress/IMP-22/completion-report.md)                                                                                        |
| IMP-23 | Implemented: verified locally, awaiting review                 | Dashboard per currency, reconciled with the ledger. [Report](docs/progress/IMP-23/completion-report.md)                                                                        |
| IMP-24 | Partially implemented: verified locally; staging drill blocked | P0 journey, security sweep of every route, payments a11y smoke, local backup/restore rehearsal. Staging parts need IMP-05. [Report](docs/progress/IMP-24/completion-report.md) |
| IMP-25 | Partially implemented: documents drafted; decision blocked     | G4 evidence pack (recommendation: hold) and training draft. Walkthrough needs staging and people. [Report](docs/progress/IMP-25/completion-report.md)                          |

## Sprint 6 progress

| Task   | Status                                                  | Notes                                                                                                                                                                                                                  |
| ------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-26 | Implemented: verified locally, awaiting review          | Credit notes with per-line and per-tax caps, maker-checker, TX-03 issue and apply, receipts/settlements schema; cancel now refused when payments or credits exist. [Report](docs/progress/IMP-26/completion-report.md) |
| IMP-27 | Implemented: verified locally (automated); PDFs pending | Credit note screens (scope v1), receipts and bank settlements API and payment-screen panels. [Report](docs/progress/IMP-27/completion-report.md)                                                                       |
| IMP-28 | Implemented: verified locally, awaiting review          | Quotations: frozen shared versions, exact-revision acceptance, one-time conversion to a draft invoice. [Report](docs/progress/IMP-28/completion-report.md)                                                             |
| IMP-29 | Implemented: verified locally; manual test pending      | Quotation screens (scope v1). [Report](docs/progress/IMP-29/completion-report.md)                                                                                                                                      |
| IMP-30 | Partially implemented: finance sign-off pending         | AT-12–15/17 regression passed locally; credit/refund policies and PDFs need finance. [Report](docs/progress/IMP-30/completion-report.md)                                                                               |

## Sprint 7 progress

| Task   | Status                                                                                                   | Notes                                                                                                                                                   |
| ------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-31 | Implemented: verified locally, awaiting review                                                           | Recurring schedules: one draft per date, pause, missed runs to review, never issues. [Report](docs/progress/IMP-31/completion-report.md)                |
| IMP-32 | Implemented: verified locally (automated); manual test pending                                           | Recurring screens (scope v1). [Report](docs/progress/IMP-32/completion-report.md)                                                                       |
| IMP-34 | Implemented: verified locally; definitions need finance approval                                         | Six as-of reports and CSV/XLSX exports (API; screens are IMP-35). [Report](docs/progress/IMP-34/completion-report.md)                                   |
| IMP-35 | Partially implemented: reports screen and v1 regression verified locally; notifications blocked (IMP-33) | Reports screen with drill-down and downloads; browser checks for every P1 screen and a role matrix. [Report](docs/progress/IMP-35/completion-report.md) |

## What exists today

- A pnpm workspace on Node 26.14.0 LTS and pnpm 12.24.0, with exact pins, a 3-day
  release-age gate and lifecycle scripts denied by default.
- API (Express 5) and worker with `/health/live` and `/health/ready`, JSON logs and
  request IDs. Web (React 19 / Vite 8) status page.
- `pnpm check` (lint, format, typecheck, unit tests) and `pnpm build`.
- A database foundation (IMP-02): local PostgreSQL 17 via `pnpm db:up`, a private
  `billing` schema, separate migrator, API, worker and support identities, a grants
  manifest, guarded synthetic reseed, and `pnpm test:integration` (38 tests on a
  throwaway server). There are no business tables yet.
- `pnpm smoke`: 11 read-only checks of the running system, including the database.
- API v1 contract foundation (IMP-03). Every `/api/v1` resource is denied until IMP-06
  supplies authentication.
- UI shell (IMP-04): every S-01–S-17 route is a gated placeholder. Development builds
  offer synthetic test users, which production builds do not contain.
- CI and environment configuration (IMP-05): written and verified locally, **not yet run
  on GitHub or deployed**.
- Identity (IMP-06/07): real sign-in with MFA, Team and Activity screens.
- Settings and directory (IMP-08 to IMP-10): company details, tax registrations, bank
  accounts, currencies and numbering; clients, contacts, addresses, services and
  categories. Still **no invoicing**.

## Pending approvals

| #   | Item                                                                                                                                                           | Owner                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 1   | IMP-01 code review and merge                                                                                                                                   | Engineering lead               |
| 2   | ADR-0001 (runtime and toolchain pinning, release-age policy)                                                                                                   | Engineering lead               |
| 3   | `AGENTS.md` draft (derived from IMP-007 §17)                                                                                                                   | Engineering lead               |
| 4   | Independent clean-clone validation (IMP-007 §06)                                                                                                               | QA                             |
| 5   | Docs folder convention (`docs/decisions` vs `docs/adr`; `docs/progress/<task>`)                                                                                | Engineering lead               |
| 6   | IMP-02 code review, including the **mandatory** review of M01a grants/roles; ADR-0002                                                                          | Engineering lead               |
| 7   | Database provisioning runbook (draft) before any Supabase project is provisioned                                                                               | Engineering lead + Ops         |
| 8   | QA validation of the isolated fixture lifecycle (IMP-007 §06)                                                                                                  | QA                             |
| 9   | IMP-08 templates built (HTML/SVG); LaTeX upload needs approval to install Tectonic                                                                             | Product + Engineering          |
| 10  | IMP-08 migration/grants review (mandatory); encryption-key handling per environment                                                                            | Engineering lead               |
| 11  | Numbering format and yearly restart (D02); readiness rules                                                                                                     | Finance                        |
| 12  | IMP-11 migration/grants review (mandatory), incl. DELETE on draft lines; tax treatment list (D01)                                                              | Engineering lead + Finance     |
| 13  | Finance approval of the calculation fixtures and rounding policy (IMP-12) and of the tax-context rules (IMP-13) — D01                                          | Finance                        |
| 14  | Settings screens for tax rules, LUTs and exchange rates (not in any task yet; needed before real invoices)                                                     | Product + Engineering          |
| 15  | IMP-16/19 migrations and grants review (mandatory); Playwright-for-Puppeteer substitution (IMP-19)                                                             | Engineering lead               |
| 16  | D02: cancellation window and back-dating; e-invoicing applicability per registration; real IRP provider                                                        | Finance + Product              |
| 17  | Inspect a sample issued PDF (layout, legal fields, totals); approve template branding                                                                          | Finance + Product              |
| 18  | IMP-21 migration/grants review (mandatory); partial reversals and cross-currency settlement (D02)                                                              | Engineering lead + Finance     |
| 19  | Should VIEWER see payments (`payment.read`)? Needs a role-grant migration if yes                                                                               | Product                        |
| 20  | Manual screen-reader pass of the P0 screens (UXD §14)                                                                                                          | QA                             |
| 21  | IMP-26 M03b migration/grants review (mandatory); credit policy D02 (refunds, cross-invoice use, cancellation, IRP credits)                                     | Engineering lead + Finance     |
| 24  | IMP-31 M04c migration/grants review (mandatory); generation in API vs worker; month-end, 3-day missed-run grace and resume defaults                            | Engineering lead + Finance/Ops |
| 22  | IMP-28 M04b migration/grants review (mandatory); IMP-30 finance adjustment sign-off                                                                            | Engineering lead + Finance     |
| 25  | IMP-34 report definitions (aging buckets, cohort collection rate, statement and tax-summary scope, credit-note FX); synchronous exports instead of export jobs | Finance + Engineering lead     |

## Decisions (IMP-007 §18)

| ID  | Decision                                                                                                                                       | Owner               | Due    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------ |
| D01 | GST/IRP, export/LUT, rates, rounding, FX                                                                                                       | Finance             | S1–3   |
| D02 | Numbering/backdating, credits/cancellation, TDS/refund, reversals                                                                              | Finance             | S2–6   |
| D03 | Maker-checker, record visibility, privileged MFA/recovery — **DECIDED 2026-12-02** ([record](docs/decisions/D03-identity-access-decisions.md)) | Product             | S1–2   |
| D04 | Legal name/logo, bank details, template approval                                                                                               | Brand               | S2–4   |
| D05 | Provider plan/region, email/domain, retention, migration                                                                                       | Ops                 | S1, S7 |
| D06 | Staffing, capacity, budget, gate dates                                                                                                         | Product/engineering | **S1** |

## Risks and issues

- **Finding:** `AGENTS.md`, `TASKS.md` and `README.md` were committed empty in the
  baseline commit. They were populated during IMP-01. `AGENTS.md` is a draft until
  reviewed.
- **Resolved (2026-12-02):** Sprint 1 verification was blocked by
  `ERR_PNPM_UNSUPPORTED_ENGINE`, because the machine's Homebrew Node was 25.9.0. The
  machine was upgraded to Node 26.14.0, with no repository configuration changes. All
  seven quality gates now pass locally. See the
  [resolution](docs/progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md) and the
  [Sprint 1 testing report](docs/testing/SPRINT-01-testing-report.md). Residual risk:
  Homebrew `node` floats, so engineers should use a version manager that reads
  `.nvmrc`, or `brew pin node`. CI, Docker and deployment runtimes must match
  `.nvmrc` (IMP-05).
- Verified on macOS arm64 only. Linux CI verification comes with IMP-05.
- **Process note:** IMP-02 to IMP-05 were built on top of the unreviewed IMP-01, at the
  user's request. Review changes to an earlier task may require rework of later ones.
- **Blocked (IMP-05):** a GitHub repository (CI runs, branch protection, the `staging`
  environment), a Supabase staging project, and Render and Vercel accounts (D05). No
  provider resource exists and nothing is deployed.
- **Local note:** a `pnpm start` launched at 17:02 is still serving the pre-IMP-02 build.
  Restart it to test IMP-02.
- Risks R-01 to R-09 (IMP-007 §18) are unchanged. None are mitigated yet beyond R-07
  (agent drift), which is partly covered by the AGENTS.md draft and trace IDs.
