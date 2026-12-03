# Task register

Source: IMP-007 v1.0 §06–13. Titles are condensed; IMP-007 is authoritative for scope and
acceptance.

**Status values** (IMP-007 §19): planned → in progress → implemented → verified → accepted.
A task is **Done** only when it is _accepted_: reviewed code, passing CI, QA evidence
and any required stakeholder approval. Agent claims alone never make a task Done.
**Blocked** means the task is waiting on dependencies or approvals.

_Last updated: 2026-12-02 (IMP-11 implementation; IMP-06 to IMP-10 committed as ca395c9)._

## Sprint 1: Foundation & delivery skeleton (E01, gate G0)

**Sprint status: all five Sprint 1 tasks implemented and verified locally; none Done. G0 not met.**
Every task awaits review. IMP-02 to IMP-05 were built before IMP-01 was merged, on the user's
authorization. IMP-05 is blocked on provider accounts for real CI runs and staging.

| Item                                                                                 | Status                                                                                              | Evidence                                                            |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Environment blocker `ERR_PNPM_UNSUPPORTED_ENGINE` (Node 25.9.0)                      | **Resolved locally** (machine Node → 26.14.0; no config changes). CI/Docker/deploy runtimes: IMP-05 | [Resolution](docs/progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md)     |
| Quality gates on Node 26.14.0 (install, lint, format, typecheck, test, build, start) | **All 7 pass locally**, exit 0 (start: probes 200, clean stop). Not CI evidence                     | [Sprint 1 testing report](docs/testing/SPRINT-01-testing-report.md) |

| Task   | Days | Title                                                                     | Depends on | Status                                                                                                            | Evidence                                                          |
| ------ | ---: | ------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| IMP-01 |    3 | Bootstrap pnpm workspace, version locks, health checks, lint/typecheck    | —          | **Implemented: verified locally, awaiting review**                                                                | [docs/progress/IMP-01](docs/progress/IMP-01/completion-report.md) |
| IMP-02 |    3 | M01a private schema, roles/grants, migration runner, fixtures, PG harness | 01         | **Implemented: verified locally, awaiting review** (grants review mandatory)                                      | [docs/progress/IMP-02](docs/progress/IMP-02/completion-report.md) |
| IMP-03 |    2 | API v1 contracts: Zod DTOs, error envelope, request IDs, OpenAPI skeleton | 01         | **Implemented: verified locally, awaiting review**                                                                | [docs/progress/IMP-03](docs/progress/IMP-03/completion-report.md) |
| IMP-04 |    3 | UX tokens, layout shell, route guard, component catalogue                 | 01         | **Implemented: verified locally, awaiting review** (design sign-off and D03 pending)                              | [docs/progress/IMP-04](docs/progress/IMP-04/completion-report.md) |
| IMP-05 |    3 | CI, secret scanning, dev/staging environments, provider spike             | 01, 02     | **Implemented: verified locally; blocked** on GitHub/Render/Vercel/Supabase accounts for real CI runs and staging | [docs/progress/IMP-05](docs/progress/IMP-05/completion-report.md) |

## Sprint 2: Identity, settings & directory (E02, gate G1)

**Sprint status: IMP-06, IMP-07, IMP-09 and IMP-10 implemented; IMP-08 partially implemented (templates not built). Committed as `ca395c9` on `feature/imp-06-07-identity`.** Decision D03 recorded.

| Task   | Days | Title                                                                  | Depends on | Status                                                                                                        |
| ------ | ---: | ---------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------- |
| IMP-06 |    3 | M01b identity, RBAC, invitations, scopes, audit; Supabase Auth adapter | 02, 03     | **Implemented: verified locally (incl. live Supabase check), awaiting review** (auth/grants review mandatory) | [docs/progress/IMP-06](docs/progress/IMP-06/completion-report.md) |
| IMP-07 |    3 | Login/invite/recovery, team and audit views                            | 04, 06     | **Implemented: verified locally (automated); manual sign-in test pending**                                    | [docs/progress/IMP-07](docs/progress/IMP-07/completion-report.md) |
| IMP-08 |    3 | Versioned company settings, registrations, banks, templates, sequences | 02, 06     | **Partially implemented: verified locally; templates not built** (migration/grants review mandatory)          | [docs/progress/IMP-08](docs/progress/IMP-08/completion-report.md) |
| IMP-09 |    3 | Client/contact/address/service/category CRUD, search, archive          | 06, 08     | **Implemented: verified locally, awaiting review**                                                            | [docs/progress/IMP-09](docs/progress/IMP-09/completion-report.md) |
| IMP-10 |    3 | S-04/05 directory and S-17 settings forms                              | 04, 08, 09 | **Implemented: verified locally (automated); manual test pending**                                            | [docs/progress/IMP-10](docs/progress/IMP-10/completion-report.md) |

## Sprint 3: Drafts, tax & FX (E03, gate G2)

| Task   | Days | Title                                                                     | Depends on         | Status                                                                                                                                       |
| ------ | ---: | ------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-11 |    3 | M02a invoice header/lines/tax components, FX/export; M04a jobs primitives | 02, 08, 09         | **Implemented: verified locally, awaiting review** (migration/grants review mandatory; branch `feature/imp-11-billing-model`, not committed) |
| IMP-12 |    3 | Decimal billing engine                                                    | 11                 | Planned                                                                                                                                      |
| IMP-13 |    3 | Tax-context strategy: GST, non-GST, export/LUT, FX, effective dates       | 11, 12             | Planned                                                                                                                                      |
| IMP-14 |    3 | Draft API: revision, incomplete save, authoritative calculate             | 03, 09, 11, 12, 13 | Planned                                                                                                                                      |
| IMP-15 |    3 | S-07/08 invoice list/editor, preview, autosave, conflict recovery         | 04, 10, 14         | Planned                                                                                                                                      |

## Sprint 4: Approval, numbering & documents (E04, gate G3)

| Task   | Days | Title                                                            | Depends on     | Status  |
| ------ | ---: | ---------------------------------------------------------------- | -------------- | ------- |
| IMP-16 |    3 | M02b approval/events, sequence registry, snapshots, immutability | 11, 14         | Planned |
| IMP-17 |    4 | TX-01 submit/return/approve/issue/cancel, maker-checker          | 12, 13, 16     | Planned |
| IMP-18 |    3 | Worker leasing, retry, job review; IRP adapter interface (mock)  | 11, 16, 17     | Planned |
| IMP-19 |    3 | Puppeteer A4 renderer, private storage, signed downloads         | 08, 11, 17, 18 | Planned |
| IMP-20 |    2 | S-09/10 review/detail, issue confirmation, private preview       | 15, 17, 19     | Planned |

## Sprint 5: Payment ledger & MVP hardening (E05, gate G4)

| Task   | Days | Title                                                         | Depends on         | Status  |
| ------ | ---: | ------------------------------------------------------------- | ------------------ | ------- |
| IMP-21 |    4 | M03a payments, allocations/reversals, TX-02                   | 16, 17             | Planned |
| IMP-22 |    3 | S-11 payment recording/allocation/reversal UI                 | 04, 20, 21         | Planned |
| IMP-23 |    3 | S-03/S-07 history and KPIs, audit read                        | 07, 15, 21         | Planned |
| IMP-24 |    3 | P0 integration, race, security, a11y smoke, restore rehearsal | 18, 19, 20, 22, 23 | Planned |
| IMP-25 |    1 | Staging walkthrough, training draft, P0 gate decision         | 24                 | Planned |

## Sprint 6: Adjustments, reconciliation & quotations (E06, gate G5)

| Task   | Days | Title                                                         | Depends on | Status  |
| ------ | ---: | ------------------------------------------------------------- | ---------- | ------- |
| IMP-26 |    4 | M03b credits, receipts, settlements; TX-03                    | 16, 21     | Planned |
| IMP-27 |    4 | Credit note screens, receipts, reconciliation, bank fees/FX   | 19, 22, 26 | Planned |
| IMP-28 |    3 | M04b quotes, acceptance evidence, TX-04 conversion            | 11, 14, 17 | Planned |
| IMP-29 |    2 | S-06 quote list/editor/detail                                 | 15, 28     | Planned |
| IMP-30 |    2 | Ledger/credit/receipt regression; finance adjustment sign-off | 26, 27, 29 | Planned |

## Sprint 7: Automation, delivery & reporting (E07, gate G6)

| Task   | Days | Title                                                      | Depends on         | Status  |
| ------ | ---: | ---------------------------------------------------------- | ------------------ | ------- |
| IMP-31 |    3 | M04c recurring schedules/occurrences                       | 18, 28             | Planned |
| IMP-32 |    2 | S-13 schedule screens                                      | 04, 15, 31         | Planned |
| IMP-33 |    3 | Email adapter, signed webhooks, reminders, suppression     | 18, 19, 23         | Planned |
| IMP-34 |    4 | M05b reports, aging, CSV/XLSX exports                      | 21, 23, 26, 27     | Planned |
| IMP-35 |    3 | S-14 reports UI, notifications, integrated a11y regression | 07, 23, 32, 33, 34 | Planned |

## Sprint 8: Release validation & cutover (E08, gate G7)

| Task   | Days | Title                                                              | Depends on         | Status  |
| ------ | ---: | ------------------------------------------------------------------ | ------------------ | ------- |
| IMP-36 |    3 | Performance, security, integrity validation; close P0/P1           | 24, 30, 35         | Planned |
| IMP-37 |    3 | Tax/IRP validation, official PDF branding, finance UAT             | 13, 18, 19, 26, 36 | Planned |
| IMP-38 |    3 | M05 final review, migration rehearsal, legacy dry run              | 34, 36             | Planned |
| IMP-39 |    3 | Runbook, monitoring, incident drill, controlled production rollout | 33, 36, 37, 38     | Planned |
| IMP-40 |    2 | Pilot onboarding, hypercare handover, KPI baseline                 | 39                 | Planned |
