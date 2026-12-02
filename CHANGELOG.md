# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[SemVer](https://semver.org/) once releases begin.

## [Unreleased]

### Added: IMP-05 CI, secret scanning and environments (implemented; provider setup blocked)

- `.github/workflows/ci.yml`: quality, PostgreSQL 17 integration, browser tests (dev
  build and production build), gitleaks (history and files) and `pnpm audit`. Actions
  are pinned by commit SHA (3-day release-age rule), the image by digest and gitleaks by
  SHA-256. No secrets.
- `.github/workflows/migrate-staging.yml`: manual, `staging`-environment-gated
  migrations. The migration identity is never given to services.
- Environment separation: `APP_ENV` must equal the database's `billing.environment`
  marker. Readiness fails and `deploy-migrate` refuses otherwise.
- `render.yaml` (staging API and worker) and `apps/web/vercel.json` (SPA and security
  headers; mirrored by `vite preview`).
- `pnpm ci:local`, `pnpm scan:secrets`, `pnpm check:bundle`, `pnpm test:e2e:prod`, and
  `.gitleaks.toml`.
- Docs: SPIKE-01 (provider compatibility) and `docs/runbooks/environments.md`.

### Added: IMP-04 UI shell (implemented, awaiting review)

- Tailwind 4 semantic tokens (UXD §03–04); shadcn/ui-style components; the component
  catalogue (`/dev/components`, development builds only).
- App shell:
  - skip link and header;
  - 240px sidebar collapsible to 64px, and a focus-trapped drawer below 1024px;
  - focus moves to the page title after navigation.
- Routes for all S-01–S-17 screens as placeholders, with a session guard, a role guard
  and a release scope (P1 hidden in MVP). No fake amounts.
- Synthetic test users in development builds only.
- TanStack Query (status card) and Zustand (UI state).
- Vitest, Testing Library and Playwright with axe at 320px and 1440px.

### Added: IMP-03 API v1 contracts (implemented, awaiting review)

- `@billing/validation`: Zod 4 primitives (decimal strings, ISO dates, UUIDs, currency
  codes), the error catalogue and envelope, data and list envelopes, `ListQuery`
  (25/100), `RevisionAction` and `Idempotency-Key`.
- An OpenAPI 3.1 document generated from Zod, committed as
  `docs/contracts/openapi.v1.json` with a drift test.
- API:
  - the `/api/v1` router with a fail-closed auth gate and permission guard;
  - request validation (400/422 with field paths) and response-contract validation;
  - signed, filter-bound cursors;
  - a CORS allowlist, security headers and a single error handler.
- Config `API_CORS_ORIGINS` and `API_CURSOR_SECRET`.

### Added: IMP-02 database foundation (implemented, awaiting review)

- `database/` package (`@billing/database`): PostgreSQL 17 target, Prisma 7.10.1
  migrations (`prisma migrate deploy` as the migration identity only).
- M01a migration: private `billing` schema (asserted, migrator-owned), PUBLIC revoked,
  runtime identities limited to `USAGE` (no DDL), PUBLIC `EXECUTE` revoked on future
  functions, Supabase browser roles denied.
- Identities `billing_migrator`, `billing_api`, `billing_worker` and `billing_support`
  (least privilege), with automated provisioning for local and test databases and a
  draft runbook for staging and production.
- `database/grants.manifest.json`, compared exactly with the live database by
  integration tests.
- Synthetic fixture framework: deterministic IDs, idempotent, transactional, guarded
  by the persisted `billing.environment` local/test marker.
- Isolated PostgreSQL integration harness and `pnpm test:integration` (38 tests).
- Local database commands: `pnpm db:up`, `db:down`, `db:status`, `db:migrate:dev`,
  `db:seed:test` and `db:reset:local`. Data and credentials live in git-ignored
  `.local/`.
- API and worker: `database` readiness check through their own runtime identities.
  They refuse the migrator identity, require the URL in production, and require TLS
  for remote hosts.
- Web status page lists readiness checks ("Database: Connected"). `pnpm smoke` now
  runs 11 checks.
- ADR-0002, IMP-02 task documents and the plain-language guide
  `docs/guides/IMP-02-explained-simply.md`.

### Changed: IMP-02

- `pnpm-workspace.yaml`: `database` added to the workspace; reviewed install scripts
  (`@prisma/engines` allowed, `prisma` denied).
- Worker health server supports asynchronous readiness checks.
- API and worker `dev`/`start` load `.local/db.env` when present; real environment
  variables take precedence.

### Added: IMP-01 foundation (implemented, awaiting review)

- pnpm workspace (`apps/web`, `apps/api`, `apps/worker`, `packages/shared`) with a
  committed `pnpm-lock.yaml`.
- Runtime and toolchain pinning: Node 26.14.0 LTS (`.nvmrc`, `.node-version`,
  enforced `engines`), pnpm 12.24.0 (`packageManager`) and exact dependency versions.
  See ADR-0001.
- Supply-chain controls: 3-day `minimumReleaseAge` with no exemptions; dependency
  lifecycle scripts denied (`allowBuilds`).
- API: Express 5 with `/health/live` and `/health/ready`, UUID request IDs, JSON access
  log without query strings, a provisional error envelope, and graceful shutdown.
- Worker: runner loop with heartbeat-based readiness, a health server, and graceful
  shutdown. No job processing yet.
- Web: React 19 / Vite 8 status page with an accessible live region; static
  `/health.json`; dev and preview proxy for API probes.
- Shared: health payload contract and a platform-neutral structured logger.
- Quality: `pnpm check` (ESLint strict type-checked with zero warnings, Prettier,
  strict TypeScript, Vitest; 28 unit tests) and `pnpm build`.
- Documentation: README with documented commands, an `AGENTS.md` draft, ADR-0001,
  IMP-01 task documents, task register, project status and traceability matrix.
- `.env.example` separating browser-public `VITE_*` values from server-only settings.

### Fixed: Sprint 1 environment blocker (documentation only)

- Documented the resolution of `ERR_PNPM_UNSUPPORTED_ENGINE` on Node 25.9.0 (machine
  upgraded to Node 26.14.0; no configuration, lockfile or dependency changes):
  `docs/progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md`,
  `docs/testing/SPRINT-01-testing-report.md` and gate evidence.
- README: Node installation methods, environment checks, troubleshooting for the
  engine error, and the runtime rule for future CI, Docker and deployment.

### Added: testing aids

- `pnpm smoke` (`scripts/smoke.js`): read-only PASS/FAIL check of a running system
  (9 checks across API, worker and website). Exits 1 on any failure.
- Plain-language guide for non-technical readers: `docs/guides/IMP-01-explained-simply.md`.

### Changed

- `.gitignore` now also excludes `node_modules`, build output, `.env*` (except
  `.env.example`), coverage, logs and editor folders.
