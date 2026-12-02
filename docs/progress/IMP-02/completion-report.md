# IMP-02: Completion report

| Field  | Value                                                                                                                            |
| ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Task   | IMP-02: M01a private billing schema, roles/grants, migration runner, synthetic fixtures, isolated PostgreSQL integration harness |
| Status | **Implemented: verified locally. Awaiting review.** _Not Done._                                                                  |
| Date   | 2026-12-02                                                                                                                       |

## Why this is not marked Done

- **Mandatory human review.** IMP-007 §17 requires human review for "schema grants" and
  migrations. ADR-0002 and the M01a SQL need engineering-lead approval.
- **No CI evidence.** CI arrives with IMP-05.
- **No QA validation.** QA has not validated the isolated fixture lifecycle, which
  IMP-007 §06 asks for.
- **Upstream not merged.** IMP-01, which IMP-02 depends on, is itself still awaiting
  review and merge.
- **Not committed.** Nothing is committed yet.

## Acceptance criterion

> "Clean migration + safe reseed; runtime cannot DDL; browser roles denied. SR-X01/03; AT-22/27."

| Clause               | Verdict (local)               | Evidence                                                                                                                                                                  |
| -------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean migration      | Met                           | Clean apply, idempotent re-apply, ownership and history-table placement tests. Clean-copy `db:up` and `db:reset:local`                                                    |
| Safe reseed          | Met (mechanism)               | Guard, determinism, idempotency, rollback and anti-spoofing tests. **No real fixture sets exist yet**: M01a has no tables. Identity and currency fixtures come with M01b. |
| Runtime cannot DDL   | Met                           | 15 privilege tests across 3 runtime identities, plus runner and service refusals                                                                                          |
| Browser roles denied | Met                           | Leaked-grant revocation test with emulated `anon` and `authenticated`                                                                                                     |
| SR-X01 / SR-X03      | Partially met (M01a scope)    | Least-privilege identities, manifest equality, no secrets in output, TLS rule                                                                                             |
| AT-22 / AT-27        | Contributing evidence (local) | The full ATs span many tasks                                                                                                                                              |

Totals: 48 unit tests and 38 integration tests pass; smoke 11/11. See the
[testing report](testing-report.md).

## Deliverables

- `database/`: the `@billing/database` package, containing:
  - Provisioning, the migration runner, guards, fixtures, the runtime pool and the
    readiness check.
  - The local DB CLI and the test harness.
  - The Prisma 7 config and schema, the M01a migration, and `grants.manifest.json`.
  - 12 unit tests and 38 integration tests.
- API and worker: database configuration, a `database` readiness check and graceful
  pool shutdown. The worker health server handles asynchronous checks.
- Web: the status page lists readiness checks in plain language.
- `pnpm smoke`: 11 checks, including the database.
- Docs:
  - ADR-0002.
  - `docs/runbooks/database-provisioning.md` (draft).
  - Updates to README, AGENTS.md and `.env.example`.
  - This folder, including the evidence files.
  - A plain-language guide.

## Changes outside the task folder

| Change                                                                                                                      | Why                                     |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `pnpm-workspace.yaml`: `database` added to the workspace; `allowBuilds` gains `prisma: false` and `'@prisma/engines': true` | Package added; reviewed install scripts |
| Root `package.json`: `db:*`, `test:integration`; `dev` also builds `database`                                               | Documented commands (IMP-007 §04)       |
| `.gitignore`: `.local/`                                                                                                     | Local DB data and generated credentials |
| Installed `postgresql@17` with Homebrew on this machine                                                                     | Target major for local and test         |

## Deviations

| #   | Deviation                                                                               | Rationale                                                                                              | Needs                    |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------ |
| 1   | The schema is created by provisioning; the migration asserts it rather than creating it | The migrator must not hold database-level CREATE                                                       | Lead approval (ADR-0002) |
| 2   | Prisma Client is not yet generated; health checks use `pg`                              | No models exist in M01a                                                                                | none                     |
| 3   | `_prisma_migrations` lives in `billing`                                                 | `public` is closed to everyone                                                                         | Lead approval            |
| 4   | Fixture framework only, with no fixture data                                            | No tables in M01a; BSD-006 §26 fixtures belong to M01b                                                 | none                     |
| 5   | API and worker `dev`/`start` load `.local/db.env` when present                          | Zero-setup local testing; real env vars always win, and deployments run `node dist/*` without the file | Lead approval            |

## Blockers

None for IMP-02 itself.

## Pending approvals

1. Engineering lead: review the M01a SQL, roles and grants (mandatory), ADR-0002 and the
   runbook.
2. QA: independent validation of the fixture lifecycle.
3. User or lead: authorization to commit, and to start the next task (IMP-03, IMP-04 or
   IMP-05).
