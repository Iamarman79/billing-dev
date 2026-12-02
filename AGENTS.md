# AGENTS.md: rules for contributors and AI coding agents

> **Status: DRAFT, pending engineering-lead review.** Derived from IMP-007 §17
> ("Repository instructions (AGENTS.md baseline)") during IMP-01. Until approved, the
> IMP-007 baseline text takes precedence wherever the two differ.

AI agents may propose code and tests. Humans keep authority over financial policy,
security, secrets, irreversible migrations and deployment.

## 1. Before you change anything

1. Read `docs/baseline/` in order (PRD, TRD, WFD, UXD, SRS, BSD, IMP). Then read the
   assigned IMP task and its linked SR/NFR, BSD tables/DB/TX and AT entries.
2. Read `TASKS.md` and `PROJECT_STATUS.md`. Confirm the task's dependencies are done
   or stubbed under an agreed contract.
3. Inspect the existing code before editing. Preserve working functionality.
4. If requirements conflict, document the conflict and stop the affected action.
   **Never invent a tax rule or silently change a contract.**

## 2. Scope discipline

- Work on one task and one branch per bounded change. Do not start another task
  without authorization.
- Identify the dependencies and the files you will change. Add or update tests.
  Implement the minimal change. Run the relevant checks. Report the evidence.
- Do not rewrite unrelated modules. Do not add dependencies without review: pin
  exact versions, and let the 3-day `minimumReleaseAge` gate stand.
- Commit, push or open a PR only when asked.

## 3. Hard prohibitions

- No live customer data, production keys, real email recipients, production IRP
  credentials or real payment actions in development or tests. Use synthetic fixtures
  and fake or sandbox adapters only.
- No direct production SQL, database reset, force push, disabling auth, unchecked
  migration or secret exposure. Agents get least privilege and sandbox-only DB and
  provider access.
- No fake passing tests, skipped assertions or hidden bypasses. This includes
  `minimumReleaseAgeExclude`, `allowBuilds` grants, `--no-verify` and lint disables
  added without justification.

## 4. Financial-integrity invariants (apply from IMP-11 onward)

- Use exact decimal types for money; never binary floating point. Totals are always
  authoritative on the server.
- Change state only through transition services. Keep frozen snapshots of issued
  documents. Use idempotency keys and client-first lock ordering.
- Make no external network calls inside financial DB transactions.
- Preserve audit and ledger history. Correct with reversals, never by editing or
  deleting.

## 5. Mandatory human review

Changes touching any of the following need human code-owner review: auth,
taxation, FX, numbering, posted ledger, schema grants, irreversible data operations,
external effects and release. **No agent can approve a deployment.**

## 6. Engineering conventions (established in IMP-01 to IMP-05)

| Topic   | Convention                                                                                                                                            |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime | Node 26.14.0 LTS and pnpm 12.24.0. Use exact pins only. See ADR-0001.                                                                                 |
| Layout  | `apps/{web,api,worker}` and `packages/*`. Packages expose `src` via the `@billing/source` export condition in dev and test, and `dist` in production. |
| Quality | `pnpm check` (lint with 0 warnings, Prettier, strict TS typecheck, Vitest) and `pnpm build` must pass.                                                |
| Logging | Use the `@billing/shared` `createLogger` only. `console.*` is a lint error. Never log secrets, tokens, bodies, query strings or financial values.     |
| Errors  | Clients see the stable envelope `{error:{code,message,fields}, requestId}` only. Never stack traces or internal messages. Finalized in IMP-03.        |
| Config  | Read from the environment and validate at startup. `VITE_*` is public; server secrets never use that prefix.                                          |

### Database (IMP-02, ADR-0002)

- **Migrations:** forward-only, in `database/prisma/migrations`, applied with
  `prisma migrate deploy` as `billing_migrator` (`DIRECT_URL`). Never edit an applied
  migration. Never run `migrate reset` or `db push` against shared databases.
- **Grants:** there are no default privileges. Every table grant to `billing_api`,
  `billing_worker` or `billing_support` is written in the migration **and** added to
  `database/grants.manifest.json`. The integration tests fail on any difference.
  Grant changes need human review.
- **Browser roles** (`anon`, `authenticated`) never receive anything in `billing`.
- **Runtime services** use only their runtime identity, never the migrator.
- **Fixtures:** synthetic only, with deterministic `fixtureId()` UUIDs and idempotent
  upserts. Never truncate. Never seed issued invoices, live approvals or credentials.
- **Destructive tooling** (reseed, reset) must keep the `billing.environment`
  local/test guard. Never weaken it to make a command work.
- **Tests:** every schema change adds integration tests (`pnpm test:integration`) using
  runtime identities, not only the superuser.

### API contracts (IMP-03)

- Define DTOs in `packages/validation` with `z.strictObject`, so unknown fields are
  rejected.
- Money and quantities are `decimalString`, never JSON numbers.
- Register named schemas in `contracts`, then run `pnpm contracts:generate` and commit
  the OpenAPI file. The drift test fails otherwise.
- Handlers report failures only with `ApiError` catalogue codes; never put internals in
  messages.
- Validate input with `parseRequest`, and send responses with `sendContract`.
- Every `/api/v1` route sits behind `requireAuth` (fail closed) and a `requirePermission`
  guard. UI gating is never the only control.

### Web UI (IMP-04)

- Use the semantic tokens in `styles.css` and the components in `components/ui`. Never
  hard-code colours.
- One H1 per page, via `PageHeader`.
- Status is shown as text, never colour alone.
- Never display invented or placeholder amounts. Show "Not available" or an explicit
  error, never 0 for a failure.
- Development-only code must sit behind `import.meta.env.DEV`. `pnpm check:bundle`
  must pass.
- Fetch server data with TanStack Query. Zustand holds transient UI state only. Never
  store tokens or financial data in browser storage.
- Every new screen gets Testing Library tests, plus Playwright coverage (axe and 320px).

### CI and environments (IMP-05)

- `pnpm ci:local` must pass before a PR.
- Pin new GitHub Actions by commit SHA, using releases at least 3 days old.
- Never add secrets to CI.
- Never weaken a gitleaks rule. Mark a deliberate fake with an inline
  `gitleaks:allow` and a reason.
- Every deployed process sets `APP_ENV`. Never point an environment at another
  environment's database, and never bypass the environment check or the `deploy-migrate`
  guard.

## 7. Reporting (every task)

Write the documents below in `docs/progress/<TASK-ID>/`. Update `TASKS.md`,
`PROJECT_STATUS.md`, `CHANGELOG.md` and `docs/traceability/traceability-matrix.md`
from actual evidence.

- `implementation-plan.md`
- `implementation-log.md`
- `testing-report.md`: actual commands and results. List tests that were not run
  explicitly.
- `completion-report.md`
- `handover.md`

Status progression: planned → in progress → implemented → verified → accepted.
**Do not mark a task done solely from agent claims.** "Done" requires reviewed code,
passing CI, QA evidence and any required stakeholder approval.
