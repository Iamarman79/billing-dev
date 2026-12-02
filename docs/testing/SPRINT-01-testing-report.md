# Sprint 1: testing report

Sprint 1 (E01, gate G0): Foundation & delivery skeleton. This report records **actual**
results only. Task-level detail for IMP-01 is in
[`docs/progress/IMP-01/testing-report.md`](../progress/IMP-01/testing-report.md).

_Last updated: 2026-12-02 (environment blocker re-verification)._

## Sprint 1 verdict

**Sprint 1 is NOT complete. Gate G0 is not met.**

| Task   | Status                                         | Quality gates (local)      | Outstanding                                                                                |
| ------ | ---------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------ |
| IMP-01 | Implemented: verified locally, awaiting review | All 7 pass, run 2026-12-02 | Code review/merge, ADR-0001 and AGENTS.md approval, QA clean-clone validation, CI (IMP-05) |
| IMP-02 | Planned: not started                           | —                          | Blocked on IMP-01 review/merge                                                             |
| IMP-03 | Planned: not started                           | —                          | Blocked on IMP-01 review/merge                                                             |
| IMP-04 | Planned: not started                           | —                          | Blocked on IMP-01 review/merge                                                             |
| IMP-05 | Planned: not started                           | —                          | Depends on IMP-01, IMP-02; needs provider access (D05)                                     |

## Run 2: environment blocker re-verification (2026-12-02)

Context: `ERR_PNPM_UNSUPPORTED_ENGINE` on Node 25.9.0. The root cause and resolution
are in
[`SPRINT-01-ENVIRONMENT-RESOLUTION.md`](../progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md).

| Field       | Value                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Environment | macOS 27.2.1, Darwin arm64; Node **v26.14.0** (`/opt/homebrew/bin/node`, LTS); pnpm **12.24.0**              |
| Location    | The working repository (not a clean copy). The engineer's local machine                                      |
| Script      | [`evidence/verify-environment-gates.sh`](evidence/verify-environment-gates.sh)                               |
| Raw output  | [`evidence/sprint-01-environment-gates-2026-12-02.txt`](evidence/sprint-01-environment-gates-2026-12-02.txt) |
| Data        | None. No database, providers or secrets. Network: npm registry metadata only                                 |

| #   | Gate                             |             Exit code | Actual result                                                                                                                                                                | Result |
| --- | -------------------------------- | --------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| E0  | Environment matches the pin      |                     — | `node` v26.14.0 arm64 LTS; pnpm 12.24.0; `.nvmrc` = `.node-version` = 26.14.0; `engines` `>=26.14.0 <27`; `engineStrict: true`                                               | PASS   |
| G1  | `pnpm install --frozen-lockfile` |                     0 | "Lockfile passes supply-chain policies"; "up to date"; lockfile SHA-256 unchanged                                                                                            | PASS   |
| G2  | `pnpm lint`                      |                     0 | No output from ESLint (`--max-warnings=0`)                                                                                                                                   | PASS   |
| G3  | `pnpm format:check`              |                     0 | "All matched files use Prettier code style!"                                                                                                                                 | PASS   |
| G4  | `pnpm typecheck`                 |                     0 | shared, api, worker, web: Done                                                                                                                                               | PASS   |
| G5  | `pnpm test`                      |                     0 | 7 files, **28/28** tests (shared 8, api 10, worker 7, web 3)                                                                                                                 | PASS   |
| G6  | `pnpm build`                     |                     0 | shared, worker, api, web: Done                                                                                                                                               | PASS   |
| G7  | `pnpm start` + HTTP probes       | −2 (SIGINT, expected) | API live/ready, worker live/ready, web `/`, `/health.json`, web→API proxy: all **200**; unknown route → 404 envelope; process alive throughout; clean stop; 0 listeners left | PASS   |

`pnpm start` is a long-running server and has no natural exit code. The pass criterion
is: the process stays alive while all probes return 200, then stops cleanly on SIGINT
with every port freed.

### Engine enforcement

| Check                                  | Result                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install refused on Node 25.9.0         | **Evidence from before the fix:** the reported error and IMP-01 V2 (`current: {"node":"25.9.0"}`, exit 1). Configuration is unchanged since then.                                                       |
| Re-run against the old 25.9.0 keg (E1) | Still refused (exit 1), but that keg can no longer run after the Homebrew upgrade, so pnpm saw `"node":"99999.0.0"`. This shows enforcement is still on. **It is not a faithful Node 25 reproduction.** |

## Not run or not applicable

| Item                                   | Reason                                                                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| CI pipeline run                        | No CI exists. IMP-05                                                                                                             |
| Docker image build                     | No Dockerfile exists. Not planned before IMP-05                                                                                  |
| Deployed environments (Render, Vercel) | Not provisioned. IMP-05 (D05)                                                                                                    |
| Linux / Windows                        | macOS arm64 only                                                                                                                 |
| Clean clone (`git clone`)              | Run 2 used the working tree. A clean-copy run was done in IMP-01 (Run 1). A true clean clone needs a commit (none was requested) |
| `pnpm dev`                             | Not one of the required gates for this re-verification. It passed in IMP-01 V6 under Node 26.14.0                                |
| Fresh Node 25 reproduction             | No runnable Node 25 remains on the machine (see above)                                                                           |
| IMP-02 to IMP-05 acceptance criteria   | The tasks have not started                                                                                                       |

## Run history

| Run | Date       | Scope                                          | Node                       | Outcome                                                         |
| --- | ---------- | ---------------------------------------------- | -------------------------- | --------------------------------------------------------------- |
| 1   | 2026-12-02 | IMP-01 clean-copy verification (V1 to V8)      | 26.14.0 (temporary binary) | All pass. [IMP-01 report](../progress/IMP-01/testing-report.md) |
| —   | 2026-12-02 | Sprint 1 verification on the default toolchain | 25.9.0                     | **Blocked:** `ERR_PNPM_UNSUPPORTED_ENGINE`; no gate could run   |
| 2   | 2026-12-02 | Environment blocker re-verification (G1 to G7) | 26.14.0 (installed)        | All pass. This report                                           |

## Open blockers

None for local development. Blockers to Sprint 1 completion are listed under the
verdict above and in the resolution document,
[§6](../progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md#6-outstanding-items).
