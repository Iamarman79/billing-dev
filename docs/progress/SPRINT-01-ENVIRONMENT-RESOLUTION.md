# Sprint 1: development-environment blocker resolution

| Field      | Value                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| Date       | 2026-12-02                                                                                            |
| Sprint     | 1: Foundation & delivery skeleton (E01, gate G0)                                                      |
| Affects    | All Sprint 1 work. IMP-01 verification; IMP-02 to IMP-05 cannot start on a machine that fails install |
| Severity   | Blocker (local environment), not a code defect                                                        |
| Status     | **Resolved on the engineer's machine.** All seven quality gates pass (exit 0)                         |
| Not solved | CI, Docker and deployment runtimes do not exist yet (IMP-05). See [§6](#6-outstanding-items)          |

## 1. Issue

During Sprint 1 verification, `pnpm install --frozen-lockfile` failed:

```text
ERR_PNPM_UNSUPPORTED_ENGINE
× Unsupported engine for …/company-billing: wanted: {"node":">=26.14.0 <27"}
  (current: {"node":"25.9.0","pnpm":"12.24.0"})
```

| Item              | Value                              |
| ----------------- | ---------------------------------- |
| Node.js on `PATH` | 25.9.0 (Homebrew `node` formula)   |
| Required Node.js  | `>=26.14.0 <27` (approved 26.14.0) |
| pnpm              | 12.24.0 (matches `packageManager`) |

No later gate (lint, format, typecheck, test, build, start) can run without an install.

## 2. Root cause

The repository's configuration was **correct and consistent**. The engineer's machine
was not.

1. The only Node on `PATH` was Homebrew's `node` 25.9.0 (`/opt/homebrew/bin/node`).
   Node 25 is a non-LTS line. It falls outside the approved range in ADR-0001.
2. `engineStrict: true` in `pnpm-workspace.yaml` makes pnpm refuse the install. This
   is the intended control (TR-01 version policy, NFR-09), not a fault.
3. IMP-01 verification had run with a **separately downloaded** Node 26.14.0 binary in
   a temporary session directory. That binary was never installed on the machine. So
   the IMP-01 evidence was valid, but the machine's default toolchain could not
   reproduce it. The IMP-01 report recorded this risk ("Local engineering machines may
   have non-LTS Node 25") without fixing the machine.

Contributing factor: Homebrew's `node` formula floats to the latest release. It does
not follow `.nvmrc`, so a Homebrew-managed Node can drift away from the pin in either
direction.

## 3. Verification of configuration (no changes required)

| Source                                                        | Value                                                              | Consistent                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `.nvmrc`                                                      | `26.14.0`                                                          | Yes                                                                                         |
| `.node-version`                                               | `26.14.0`                                                          | Yes                                                                                         |
| `package.json` `engines.node`                                 | `>=26.14.0 <27`                                                    | Yes                                                                                         |
| `package.json` `engines.pnpm`                                 | `>=12.24.0 <13`                                                    | Yes                                                                                         |
| `package.json` `packageManager`                               | `pnpm@12.24.0`                                                     | Yes                                                                                         |
| `pnpm-workspace.yaml`                                         | `engineStrict: true`, `saveExact: true`, `minimumReleaseAge: 4320` | Yes (unchanged)                                                                             |
| `apps/{api,web,worker}`, `packages/shared` `package.json`     | no `engines` field                                                 | Yes. pnpm applies the root `engines` to the whole workspace at install. Nothing to conflict |
| `AGENTS.md` §6, ADR-0001, `CHANGELOG.md`, `PROJECT_STATUS.md` | Node 26.14.0 / pnpm 12.24.0                                        | Yes                                                                                         |
| CI (`.github/workflows`, etc.)                                | does not exist                                                     | N/A: IMP-05                                                                                 |
| Docker (`Dockerfile`, compose)                                | does not exist                                                     | N/A: no container use is planned before IMP-05                                              |
| Deployment (Render, Vercel configuration)                     | does not exist                                                     | N/A: IMP-05                                                                                 |

## 4. Resolution

The machine was brought into line with the approved pin. **No repository configuration
was changed to get past the error.**

| Action                           | Detail                                                                                                                                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upgraded the machine's Node      | `brew upgrade node` → `/opt/homebrew/bin/node` **v26.14.0**, `arm64`, LTS "Lithium", OpenSSL 4.1.0, ICU 79.1. Homebrew's stable `node` is exactly the approved 26.14.0 on this date. Bottle checksums were verified by Homebrew.        |
| pnpm                             | Unchanged: 12.24.0.                                                                                                                                                                                                                     |
| Repository configuration         | Unchanged: `engines`, `engineStrict`, `.nvmrc`, `.node-version`, `packageManager`, `pnpm-workspace.yaml`.                                                                                                                               |
| Lockfile                         | Not regenerated. SHA-256 is identical before and after `pnpm install --frozen-lockfile`.                                                                                                                                                |
| Baseline PDFs (`docs/baseline/`) | Not touched.                                                                                                                                                                                                                            |
| README                           | Rewrote the prerequisites: install methods (version manager, Homebrew, official build with checksum), environment checks, troubleshooting for `ERR_PNPM_UNSUPPORTED_ENGINE`, and the runtime rule for future CI, Docker and deployment. |

Explicitly **not** done (prohibited): editing `engines`, setting `engineStrict: false`,
using `--config.engine-strict=false`, downgrading dependencies, or regenerating the lockfile.

### Side effects on the machine (for the record)

- `brew upgrade node` upgraded shared libraries that Node depends on (for example
  `llhttp` 9.3 → 9.4). The previous `node` 25.9.0 keg is still on disk but **can no
  longer run** (`dyld: Library not loaded: libllhttp.9.3.dylib`). It is not on `PATH`,
  so this does not matter. Remove it with `brew cleanup node`.
- Homebrew then tried to reinstall the unrelated `pkgconf` and failed: "Your Command
  Line Tools (CLT) does not support macOS 27". Node is unaffected. The machine owner
  should update the Xcode Command Line Tools (Software Update) before the next Homebrew
  build-from-source.

## 5. Verification evidence

Evidence run on the engineer's machine: macOS 27.2.1 (Darwin arm64), Node v26.14.0
(`/opt/homebrew/bin/node`), pnpm 12.24.0. Run in the working repository.

- Raw output: [`docs/testing/evidence/sprint-01-environment-gates-2026-12-02.txt`](../testing/evidence/sprint-01-environment-gates-2026-12-02.txt)
- Script: [`docs/testing/evidence/verify-environment-gates.sh`](../testing/evidence/verify-environment-gates.sh)
- Results: [Sprint 1 testing report](../testing/SPRINT-01-testing-report.md)

| Gate                             | Exit | Result                                                                                                    |
| -------------------------------- | ---: | --------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` |    0 | "Lockfile passes supply-chain policies"; "Lockfile is up to date"; lockfile SHA-256 unchanged             |
| `pnpm lint`                      |    0 | 0 errors, 0 warnings (`--max-warnings=0`)                                                                 |
| `pnpm format:check`              |    0 | "All matched files use Prettier code style!"                                                              |
| `pnpm typecheck`                 |    0 | shared, api, worker, web: Done                                                                            |
| `pnpm test`                      |    0 | 28/28 tests, 7 files (shared 8, api 10, worker 7, web 3)                                                  |
| `pnpm build`                     |    0 | shared, worker, api, web: Done                                                                            |
| `pnpm start`                     |  n/a | Long-running. All 7 health probes returned 200; 404 envelope correct; clean SIGINT stop; 0 listeners left |

`pnpm start` runs servers until it is stopped, so it has no natural exit code. The pass
criterion is: the process is still alive while every probe returns 200, and it stops
cleanly on SIGINT, freeing all ports. Because it was stopped by a signal, the recorded
exit status is −2 (SIGINT). That is expected.

**Engine enforcement after the fix:** the original refusal could not be re-run on
the same machine. The only other Node keg (25.9.0) is now unrunnable (see §4), and pnpm
reports such a binary as `"node":"99999.0.0"`, but it still refuses the install. Valid
evidence that the control rejects Node 25.9.0 remains in the reported error above and
in IMP-01 V2 ([evidence](IMP-01/evidence/final-verification-2026-12-02.txt)). The
configuration is unchanged since that run.

## 6. Outstanding items

| #   | Item                                                                                                                                                              | Owner                | Blocks                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------- |
| 1   | CI image, Docker and Render/Vercel runtime must take Node from `.nvmrc` (26.14.0) and pnpm 12.24.0. Linux verification is still outstanding.                      | IMP-05               | G0, AT-27                     |
| 2   | Homebrew `node` floats. A future `brew upgrade` can move it to 26.x (accepted) or 27 (refused). Recommend a version manager reading `.nvmrc`, or `brew pin node`. | Each engineer        | —                             |
| 3   | Update the Xcode Command Line Tools for macOS 27 on this machine (the Homebrew `pkgconf` reinstall failed).                                                       | Machine owner        | Future Homebrew source builds |
| 4   | IMP-01 code review and merge; ADR-0001 and AGENTS.md approval; independent clean-clone validation. These were all pending before this issue.                      | Engineering lead, QA | IMP-02, 03, 04                |
| 5   | IMP-02 to IMP-05 not started.                                                                                                                                     | Sprint 1 team        | **Sprint 1 completion / G0**  |

**Sprint 1 is not complete.** The environment blocker is resolved, and the IMP-01
quality gates pass locally. Gate G0 still needs IMP-01 review/merge, IMP-02 to IMP-05,
and CI evidence.
