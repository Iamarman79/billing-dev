# IMP-01: Completion report

| Field  | Value                                                                                                                |
| ------ | -------------------------------------------------------------------------------------------------------------------- |
| Task   | IMP-01: Bootstrap pnpm workspace, lock runtime/tool versions; web/API/worker health checks and shared lint/typecheck |
| Status | **Implemented: verified locally. Awaiting review.** _Not Done._                                                      |
| Date   | 2026-12-02                                                                                                           |
| Effort | Within the 3-day estimate                                                                                            |

## Why this is not marked Done

IMP-007 §17 defines Done as "reviewed code, passing relevant CI and migration tests,
contract/docs updated, QA evidence attached… Do not mark a task done solely from agent
claims." The following are still outstanding:

1. **Human code review.** Nothing is committed; no branch or PR exists.
2. **CI evidence.** CI is IMP-05; all evidence so far is local.
3. **QA validation of the clean clone.** IMP-007 §06 says "QA validates clean clone…".
4. **Approval of ADR-0001 and the AGENTS.md draft** by the engineering lead.

## Acceptance criterion

> "Clean clone installs, builds and starts using documented commands. TR-01/02/13; AT-27."

| Part                | Evidence                                                                                                                                                            | Verdict             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Installs            | `pnpm install --frozen-lockfile` exit 0 in a clean copy, with the supply-chain policy passing (V1). Wrong Node is refused (V2). Fresh pnpm bootstrap verified (V8). | Met locally         |
| Builds              | `pnpm build` exit 0. All 4 workspaces produce `dist/` (V4).                                                                                                         | Met locally         |
| Starts              | `pnpm start` and `pnpm dev`: every health probe 200; clean shutdown (V5, V6).                                                                                       | Met locally         |
| Documented commands | README "Commands", "Quick start" and "Services and health probes"                                                                                                   | Met                 |
| TR-01               | Modular monolith: one API, a separate worker, shared package. The browser calls the API only.                                                                       | Foundation in place |
| TR-02               | `apps/{web,api,worker}` and `packages/shared` boundaries. Other packages are planned in later tasks.                                                                | Partial (by design) |
| TR-13               | Version policy pinned and enforced. Structured logs with request IDs. Local dev environment. CI/staging/prod are IMP-05.                                            | Partial (by design) |
| AT-27               | Lint, typecheck and unit run locally through `pnpm check`. CI, migration, staging smoke and alert/rollback are IMP-02/05/39.                                        | Partial (by design) |

Results: 28/28 unit tests pass. Lint, format and typecheck are clean. See the
[testing report](testing-report.md).

## Deliverables

- Workspace: root `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`,
  `tsconfig.base.json`, `eslint.config.js`, Prettier/EditorConfig, `.nvmrc`,
  `.node-version`, `.env.example` and an extended `.gitignore`.
- `packages/shared`, `apps/api`, `apps/worker` and `apps/web`, with 28 unit tests.
- Docs: `README.md`, `AGENTS.md` (draft), ADR-0001, this folder (plan, log, testing
  report, completion report, handover, evidence), `TASKS.md`, `PROJECT_STATUS.md`,
  `CHANGELOG.md` and the traceability matrix.

## Deviations from the baseline

| #   | Deviation                                                                                                                                             | Rationale                                                              | Needs                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------ |
| 1   | Node **26.14.0** is pinned, while the engineer's machine runs 25.9.0.                                                                                 | The baseline requires an LTS line; 25.x is not LTS.                    | Lead approval (ADR-0001); contributors install Node 26 |
| 2   | TypeScript **6.0.3**, not the newest 7.x.                                                                                                             | typescript-eslint supports only `<6.1`.                                | Lead approval (ADR-0001)                               |
| 3   | Several pins are older than the latest release (vite 8.4.0, plugin-react 6.3.0, globals 17.14.0, pnpm 12.24.0).                                       | A 3-day release-age supply-chain gate, with no exemptions.             | Lead approval of the gate policy                       |
| 4   | Only `packages/shared` is created; validation, billing-engine, tax-engine and invoice-templates are not.                                              | They belong to IMP-03/12/13/19. Empty placeholders would add no value. | none                                                   |
| 5   | Task documents live in `docs/progress/IMP-01/`, and the matrix in `docs/traceability/`. IMP-007 §04 lists `docs/adr`; the repo uses `docs/decisions`. | Kept the existing repo folder convention.                              | Lead to confirm the convention                         |
| 6   | The web status page uses provisional CSS tokens.                                                                                                      | UX tokens are IMP-04.                                                  | none                                                   |

## Blockers

None for IMP-01 itself. The next tasks depend on the following:

- **IMP-02** needs a local or isolated PostgreSQL and the Prisma version decision.
- **IMP-05** needs GitHub repository, Render, Vercel and Supabase access and plan
  verification, plus D05 (provider plan and region).
- **D06** (staffing, capacity, budget, gate dates) is open. IMP-007 assigns it to Sprint 1.

## Pending approvals

1. Engineering lead: code review of IMP-01 and approval of ADR-0001.
2. Engineering lead: approval of the `AGENTS.md` draft.
3. QA: independent clean-clone validation.
4. Engineering lead: confirmation of the docs folder convention.
5. User or lead: authorization to commit and open the PR, and to start the next task.
