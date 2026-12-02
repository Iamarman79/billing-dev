# IMP-01: Handover

For the reviewer of IMP-01 and for engineers starting IMP-02 to IMP-05.

## State at handover (2026-12-02)

- All IMP-01 files are in the working tree, **uncommitted** on `master`; no commit
  was requested. `git status` shows a modified `.gitignore` plus the new files.
- `pnpm check`, `pnpm build`, `pnpm start` and `pnpm dev` all pass locally on Node
  26.14.0 and pnpm 12.24.0. See the [testing report](testing-report.md).

## Getting started

```sh
nvm use                         # Node 26.14.0 (.nvmrc); Node 25 is refused by design
pnpm install --frozen-lockfile
pnpm check && pnpm build
pnpm dev                        # web :5173, api :3000, worker :3100
```

To re-run the full acceptance evidence against a clean clone:
`zsh docs/progress/IMP-01/evidence/verify-clean-clone.sh <repo> <empty-dir> <node26-bin-dir>`.
The script copies the files git would carry, then runs the engine check, install,
check, build, start/dev and the probes.

## What to know before extending this

| Topic                      | Detail                                                                                                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adding a workspace package | Copy `packages/shared`. Keep the `exports` map with the `@billing/source` condition first. Build config `customConditions: []`. Add `vitest.config.ts` with `ssr.resolve.conditions`.                                                  |
| Adding dependencies        | Use exact versions (`saveExact`). Versions under 3 days old are refused, so pick an older one and **do not add exemptions**. Lifecycle scripts are denied: add an `allowBuilds` entry only after review, with a justification comment. |
| API readiness              | `createApp({ readinessChecks })`. IMP-02 should add a DB check, such as a bounded-timeout `SELECT 1`, that returns `unavailable` without leaking details (tested).                                                                     |
| Worker                     | `createRunner({ onTick })`. IMP-11/18 plug job claiming into `onTick`. The heartbeat and readiness are already wired.                                                                                                                  |
| Error envelope             | `{error:{code,message,fields},requestId}` is provisional. IMP-03 owns the final contract and the 400/401/403/409/422 tests. The fallback 400/500 branches are untested today.                                                          |
| Logging                    | Use `createLogger` only. `console.*` fails lint. Never log bodies, query strings, tokens or financial values.                                                                                                                          |
| Shared package             | It must stay platform-neutral: no Node or DOM types, because the browser imports it.                                                                                                                                                   |
| Ports and hosts            | Services use localhost outside production and `0.0.0.0` in production. `PORT` overrides the service-specific port (Render).                                                                                                            |
| `pnpm start`               | Local only. Stop with Ctrl-C (process group); a SIGTERM to the pnpm parent alone can orphan `vite preview`. Deployments run each service separately (IMP-05).                                                                          |

## Suggested inputs for IMP-05 (CI)

- Run `pnpm install --frozen-lockfile`, `pnpm check` and `pnpm build` on a Linux image
  with Node 26.14.0, and confirm Linux binaries resolve from the lockfile.
- Keep `minimumReleaseAge` and `allowBuilds` as CI policy. Add secret and dependency
  scanning (TR-13, AT-22).
- Turn the clean-clone script into a CI job, which closes the "real clone" and
  "network-cold install" gaps in the testing report.

## Open items and risks

- Review and approval of ADR-0001 and `AGENTS.md` are pending.
- Verified on macOS arm64 only.
- The version pins will age. Schedule a dependency review each sprint; a security fix
  under 3 days old needs a lead-approved exception.
