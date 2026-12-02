# IMP-01: Implementation log

Entries are in chronological order. All work was done on 2026-12-02 in the local working
tree. **Nothing has been committed**, because no commit was requested.

## 1. Discovery

- Read the baseline (IMP-007 §04, §06, §14–17, §19–21; TRD-002 §02–03, §11; SRS NFR-09/10
  and AT-27). Confirmed the IMP-01 title, dependencies (none) and acceptance criterion.
- Repository: one commit (`581be6b`). `AGENTS.md`, `TASKS.md` and `README.md` were empty.
  There was no code.
- Runtime: the local Node is 25.9.0, which is not LTS. nodejs.org `index.json` lists
  26.14.0 "Lithium" as the Active LTS. We downloaded it for verification only, into a
  session scratch directory, and verified its SHA-256 against `SHASUMS256.txt`. pnpm
  12.6.0 (Homebrew) was present; Node 25+ no longer bundles corepack.

## 2. Workspace and toolchain

- Created the root `package.json` (`packageManager`, `engines`, scripts),
  `pnpm-workspace.yaml`, `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `verbatimModuleSyntax`), `eslint.config.js`
  (`strictTypeChecked`), Prettier, EditorConfig, `.nvmrc` / `.node-version` and
  `.gitignore` (which now also excludes `.env*`, `dist`, `coverage` and editor folders).
- Checked compatibility: typescript-eslint 8.74 needs TypeScript `<6.1`, so we chose
  TypeScript 6.0.3 rather than 7.

## 3. Packages and apps

- `packages/shared`: health payload types, `aggregateStatus`, `buildHealthPayload`,
  `httpStatusForHealth`, `isHealthPayload`, and a structured JSON-lines logger in which
  reserved keys cannot be overridden.
- `apps/api`: Express 5 app factory, config validation, request-ID middleware (accepts
  UUIDs only), access log without query strings, `/health/live`, `/health/ready`, a 404
  envelope, a generic error handler (400 for malformed JSON, 500 otherwise), and
  graceful shutdown.
- `apps/worker`: a setTimeout-chained runner with a heartbeat and an in-flight await on
  stop, a node:http health server (405 for non-GET), and graceful shutdown. It
  processes no jobs.
- `apps/web`: React 19 status page with an accessible live region and retry button,
  plus `fetchApiHealth`, which never throws. Vite proxies `/health/` to the API in
  dev and preview.

## 4. Issues found during verification, and their resolution

| #   | Issue                                                                                                                                                                                          | Resolution                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | First install: `ERR_PNPM_IGNORED_BUILDS` (esbuild postinstall).                                                                                                                                | Recorded an explicit **deny**, `allowBuilds: { esbuild: false }`. tsx and Vite work through the optional platform binary (verified in dev/test/build).                                                                    |
| 2   | pnpm auto-added a `minimumReleaseAgeExclude` list for vite 8.4.1, @vitejs/plugin-react 6.3.1 and globals 17.15.0, all published less than a day earlier.                                       | **Removed the exemptions.** Set `minimumReleaseAge: 4320` (3 days) explicitly and pinned vite 8.4.0, plugin-react 6.3.0 and globals 17.14.0. A fresh resolution also selected older transitive versions.                  |
| 3   | 9 lint errors: unused `_next`, unsafe `any` access in tests, untyped `import.meta.env`, `String(RequestInfo)`, and configs listed twice in `allowDefaultProject`.                              | Ignored `_`-prefixed arguments (Express's error-handler arity), added typed body casts, added `src/vite-env.d.ts` declaring `VITE_API_BASE_URL`, used safe stringification, and narrowed `allowDefaultProject` to `*.js`. |
| 4   | Prettier failed on 9 files.                                                                                                                                                                    | Ran `prettier --write` and reviewed the diff: formatting only.                                                                                                                                                            |
| 5   | Test failure: the test sent `X-Request-Id: abc\r\ninjected`, which Node's HTTP client rejects before sending. The test was invalid, not the app.                                               | Replaced it with a legal-but-untrusted value (`<script>…`) and asserted that it is replaced by a UUID.                                                                                                                    |
| 6   | `pnpm build` failed: `shared/src/logger.ts` used `process.stdout`, but shared is also imported by the browser and builds without Node types.                                                   | Replaced it with a platform-neutral default sink (`globalThis.console.log`, typed structurally).                                                                                                                          |
| 7   | `vite preview` proxied `/health.json` to the API (404), because the proxy prefix `/health` matched it.                                                                                         | Changed the proxy key to `/health/`.                                                                                                                                                                                      |
| 8   | Production web build exposed source maps through a `sourceMappingURL` reference.                                                                                                               | Set `build.sourcemap: 'hidden'`: maps are still emitted for triage but are not referenced.                                                                                                                                |
| 9   | When `pnpm start` was sent SIGTERM to the pnpm process only, the `vite preview` child was orphaned.                                                                                            | Verified that Ctrl-C / SIGINT to the process group stops all services cleanly. The README states that `pnpm start` is for local use only; deployed services run as separate processes (IMP-05).                           |
| 10  | **Fresh-machine bootstrap failed:** the pinned pnpm 12.25.1 was itself less than 3 days old, so our own gate refused to download it. It had worked locally only because it was already cached. | Pinned pnpm **12.24.0** (5.9 days old). Re-verified the bootstrap from Homebrew pnpm 12.6.0 in a clean copy.                                                                                                              |

## 5. Documentation

- Wrote `README.md`, `AGENTS.md` (a draft, pending review), ADR-0001, the task documents
  in this folder, `TASKS.md`, `PROJECT_STATUS.md`, `CHANGELOG.md` and
  `docs/traceability/traceability-matrix.md`.

## 6. Not done (deliberately)

- No commit, branch or PR, because none was requested.
- No CI configuration (IMP-05).
- No database or migrations (IMP-02).
- No work on any other task.
