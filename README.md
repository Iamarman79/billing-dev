# Invoice & Billing Management System

Internal invoicing, payment-ledger and reporting system. The approved baseline
specifications (PRD-001, TRD-002, WFD-003, UXD-004, SRS-005, BSD-006, IMP-007) are in
[`docs/baseline/`](docs/baseline/). Delivery status is tracked in [`TASKS.md`](TASKS.md)
and [`PROJECT_STATUS.md`](PROJECT_STATUS.md).

> **Status:** Sprint 1 and IMP-06 to IMP-11 committed; IMP-12 to IMP-20 (calculation,
> tax rules, invoice drafts, approval, issuing with official numbers, background worker,
> PDFs) implemented and awaiting review. Payments, credit notes and reports are not built
> yet, and the IRP (e-invoicing) integration is a mock. Do not use with real client data.

## Repository layout

```
apps/
  web/       React + Vite + Tailwind app: sign-in, team, activity, clients, services and
             settings screens; other S-01–S-17 routes are role-gated placeholders
  api/       Express API: health, /api/v1 contracts, auth gate (fail closed), error envelope
  worker/    Background worker: runner loop and health server (no jobs yet)
packages/
  shared/      Platform-neutral types and helpers (health payload, JSON logger)
  validation/  Zod API contracts (decimal strings, envelopes, pagination) + OpenAPI 3.1
database/    Prisma migrations (private "billing" schema), DB roles/grants, fixtures,
             local DB commands, isolated PostgreSQL test harness
docs/        Baseline specs, decisions, progress, testing, handover, traceability
```

Also present:

- `.github/workflows/`: CI and the staging migration workflow.
- `render.yaml` and `apps/web/vercel.json`: staging configuration, not yet provisioned.
- `docs/contracts/openapi.v1.json`: the generated API contract.

Later tasks add `packages/{billing-engine,tax-engine,invoice-templates}`, as planned in
IMP-007 §04.

## Prerequisites

| Tool       | Version                                                   | Why exact                                      |
| ---------- | --------------------------------------------------------- | ---------------------------------------------- |
| Node.js    | **26.14.0** (Active LTS), see `.nvmrc`                    | `engines` is enforced at install               |
| pnpm       | **12.24.0**, pinned via `packageManager`                  | pnpm switches to this automatically            |
| PostgreSQL | **17.x** server binaries (local DB and integration tests) | Matches Supabase's default major. See ADR-0002 |

PostgreSQL on macOS: `brew install postgresql@17`. It is keg-only: it is not added
to PATH, starts no background service and can sit alongside other versions. The tools
find it automatically. Elsewhere, set `PG_BIN` to the PostgreSQL 17 `bin` directory.
You do **not** need to create users or databases yourself; `pnpm db:up` does it.

`.nvmrc` and `.node-version` are the single source for the Node version. Local
machines, CI images and deployment platforms must all use the version they name.

### Installing Node 26.14.0

Choose one of these methods:

| Method                        | Command                                                    | Notes                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Version manager (recommended) | `nvm install && nvm use` or `fnm use --install-if-missing` | Reads `.nvmrc` / `.node-version`, so it follows future pin changes automatically. Volta: `volta install node@26.14.0`.              |
| Homebrew (macOS)              | `brew upgrade node` (or `brew install node`)               | Homebrew `node` is 26.14.0 as of 2026-12-02. It floats: after any `brew upgrade`, re-run `node -v`. Use `brew pin node` to hold it. |
| Official installer            | <https://nodejs.org/dist/v26.14.0/>                        | Verify the download against `SHASUMS256.txt`. On Apple silicon, use the `darwin-arm64` build, not `darwin-x64`.                     |

Install pnpm by any supported method (for example Homebrew, `npm i -g pnpm` or the
standalone script). Any pnpm 12.x downloads and runs the pinned 12.24.0 from
`packageManager`. Node 25+ no longer bundles corepack, so do not rely on it.

### Verifying your environment

Run these from the repository root before installing:

```sh
node -v                # must print v26.14.0 (any 26.x ≥ 26.14.0 is accepted)
pnpm -v                # must print 12.24.0
cat .nvmrc             # 26.14.0
which node             # check that the expected installation comes first on PATH
```

### Troubleshooting `ERR_PNPM_UNSUPPORTED_ENGINE`

`pnpm install` **fails by design** on a Node outside `>=26.14.0 <27`, for example
Node 25.x:

```text
ERR_PNPM_UNSUPPORTED_ENGINE … wanted: {"node":">=26.14.0 <27"} (current: {"node":"25.9.0", …})
```

The fix is to install Node 26.14.0 (see above) and make sure it comes first on
`PATH`. Then re-run `pnpm install --frozen-lockfile`. Do **not** edit `engines`,
set `engineStrict: false`, pass `--config.engine-strict=false`, or regenerate
`pnpm-lock.yaml` to get past it. If `current` shows `"node":"99999.0.0"`, pnpm could
not run the `node` it found at all, usually a broken Homebrew keg. Check `node -v`.

`pnpm install` also fails if any dependency version was published less than 3 days ago
(`minimumReleaseAge`). Do not bypass either check; see
[ADR-0001](docs/decisions/ADR-0001-runtime-and-toolchain-pinning.md) and the
[Sprint 1 environment resolution](docs/progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md).

## Commands

Run all commands from the repository root.

| Command                                            | What it does                                                                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                   | Installs exactly what `pnpm-lock.yaml` records. Use this in CI and on fresh clones.                                              |
| `pnpm dev`                                         | Builds `packages/*`, then runs web, API and worker in watch mode.                                                                |
| `pnpm check`                                       | Lint, format check, typecheck and unit tests for every workspace. Run before every PR.                                           |
| `pnpm build`                                       | Production build of every workspace in dependency order (`dist/`).                                                               |
| `pnpm start`                                       | Runs the built output: API, worker, and web via `vite preview`.                                                                  |
| `pnpm smoke`                                       | With the system running: 11 plain PASS/FAIL/WARN checks of API, worker, database and website (read-only).                        |
| `pnpm test:integration`                            | Database integration tests against a private, throwaway PostgreSQL 17 (about 15 s).                                              |
| `pnpm db:up`                                       | Creates/starts the **local** dev database (`.local/`, port 54329), provisions roles, applies migrations, writes `.local/db.env`. |
| `pnpm db:down` / `pnpm db:status`                  | Stops it (data kept) / shows its state and applied migrations.                                                                   |
| `pnpm db:migrate:dev`                              | Applies pending migrations. Local/test databases only.                                                                           |
| `pnpm db:seed:test`                                | Applies synthetic fixtures. Refuses any database not marked `local`/`test`.                                                      |
| `pnpm db:reset:local`                              | Drops and rebuilds the local dev database (migrate + seed). Local cluster only.                                                  |
| `pnpm test:e2e`                                    | Browser tests at 320px and 1440px: keyboard, reflow, axe accessibility, role gating (Playwright).                                |
| `pnpm test:e2e:prod`                               | After `pnpm build`: the production web build under production security headers.                                                  |
| `pnpm check:bundle`                                | After `pnpm build`: the public web bundle contains no dev-only code or secrets.                                                  |
| `pnpm contracts:generate`                          | Regenerates `docs/contracts/openapi.v1.json`; a test fails if it is stale.                                                       |
| `pnpm scan:secrets`                                | gitleaks scan of committable files and git history (`brew install gitleaks`).                                                    |
| `pnpm ci:local`                                    | Runs every CI job locally, in CI order. Run it before opening a PR.                                                              |
| `pnpm admin:bootstrap -- --email <e> --name "<n>"` | One-time: invites an initial administrator (refuses once an admin is active; re-run resends).                                    |
| `pnpm format`                                      | Applies Prettier formatting.                                                                                                     |
| `pnpm clean`                                       | Removes build output.                                                                                                            |

`pnpm check` includes the API contract tests (IMP-03). Browser tests need Chromium once:
`pnpm --filter @billing/web exec playwright install chromium`.

### Quick start

```sh
nvm use                          # or fnm/volta/Homebrew: Node 26.14.0
node -v                          # v26.14.0
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm db:up                       # local PostgreSQL 17 + roles + migrations
pnpm dev                         # Ctrl-C stops web, API and worker
```

Then run `pnpm smoke` in a second terminal, and open <http://127.0.0.1:5173>.

- **Development builds** offer **test users** (Administrator, Finance, Staff, Viewer) on
  the sign-in page, so you can try every screen and permission. Real sign-in arrives
  with IMP-07.
- The dashboard's system status should show **Ready** and **Database: Connected**.
- The component catalogue is at `/dev/components` (development builds only).

## Services and health probes

| Service | Dev URL                 | Built (`pnpm start`)    | Probes                                                      |
| ------- | ----------------------- | ----------------------- | ----------------------------------------------------------- |
| web     | <http://127.0.0.1:5173> | <http://127.0.0.1:4173> | `GET /health.json` (static); `/health/*` proxies to the API |
| api     | <http://127.0.0.1:3000> | same                    | `GET /health/live`, `GET /health/ready`                     |
| worker  | <http://127.0.0.1:3100> | same                    | `GET /health/live`, `GET /health/ready`                     |

- **Liveness** (`/health/live`): the process is up. It never checks dependencies.
- **Readiness** (`/health/ready`): the service can do work. It returns **503**
  when a check is `unavailable`. The worker's `runner` check fails if its heartbeat is
  older than 3 × `WORKER_TICK_MS`. Both API and worker report a `database` check:
  `ok`, `degraded` (no database configured; development only) or `unavailable`.
- Responses are JSON (`{status, service, version, time, checks}`) with
  `Cache-Control: no-store`. They never include error details or configuration.

## Configuration

Every variable is optional for local development, and the defaults are safe. See
[`.env.example`](.env.example) for the full list. Services read real environment
variables. They do not load `.env`, with two exceptions:

- The API and worker `dev`/`start` scripts load `.local/db.env` if it exists. `pnpm db:up`
  writes that file with local connection strings and a local `DATA_ENCRYPTION_KEY`
  (encrypts bank account numbers; required in production, from the secret store). Real
  environment variables always win.
- Vite loads `VITE_*` / `WEB_*` from a root `.env` for the web app.

### Database identities (IMP-02)

| Variable              | Identity           | Used by                             |
| --------------------- | ------------------ | ----------------------------------- |
| `DATABASE_URL`        | `billing_api`      | API (runtime)                       |
| `WORKER_DATABASE_URL` | `billing_worker`   | Worker (runtime)                    |
| `DIRECT_URL`          | `billing_migrator` | Migrations and fixture tooling only |

Runtime identities **cannot create, alter or drop anything**, and they see only the
tables they are explicitly granted. Services refuse the migrator identity. In
production, the runtime URLs are required and remote hosts must use
`sslmode=require`. Shared environments are provisioned with
[docs/runbooks/database-provisioning.md](docs/runbooks/database-provisioning.md).
To override locally,
export the variables in your shell or copy `.env.example` to `.env`. `.env` is
git-ignored.

- Services bind to `127.0.0.1` outside production, and to `0.0.0.0` when
  `NODE_ENV=production`. A platform-injected `PORT` takes precedence over
  `API_PORT` / `WORKER_HEALTH_PORT`.
- Only `VITE_*` variables reach the browser bundle. **Never put secrets in them.**

### Other settings (IMP-03 to IMP-05)

| Variable             | Service     | Purpose                                                                                |
| -------------------- | ----------- | -------------------------------------------------------------------------------------- |
| `APP_ENV`            | API, worker | `local` (default), `test`, `staging` or `production`. Must equal the database marker.  |
| `API_CORS_ORIGINS`   | API         | Exact browser origins allowed cross-origin; HTTPS only in production.                  |
| `API_CURSOR_SECRET`  | API         | Secret for signing pagination cursors, at least 32 characters. Required in production. |
| `VITE_RELEASE_SCOPE` | Web         | `mvp` (default) hides P1 screens; `v1` shows them.                                     |
| `VITE_APP_ENV`       | Web         | Environment badge in the header, e.g. `staging` or `preview`.                          |

### Sign-in (IMP-06/07)

Real sign-in uses **Supabase Auth**: invite-only, with MFA required for Administrator and
Finance. Locally, put the project's values in `.local/supabase.env` (git-ignored):

- `SUPABASE_URL`: the `https://<ref>.supabase.co` API URL, not the dashboard link;
- `SUPABASE_PUBLISHABLE_KEY`;
- `SUPABASE_SECRET_KEY`: server only.

The API and the Vite dev server read the file automatically. Only the URL and the
publishable key reach the browser. Step-by-step first-admin setup:
[docs/guides/IMP-06-07-explained-simply.md](docs/guides/IMP-06-07-explained-simply.md).

## Logging and request IDs

API and worker write one JSON object per line to stdout
(`time, level, service, msg, …`). The API attaches an `X-Request-Id` (UUID) to every
response and log line. It echoes a caller-supplied ID only if that ID is a valid UUID.
Query strings and request bodies are never logged.

## Running in production

`pnpm start` runs all three services together for local verification only. Deployed
environments run each service as its own process: Vercel for the web app; Render for
the API and worker (`render.yaml`). See
[docs/runbooks/environments.md](docs/runbooks/environments.md).

- **CI** (`.github/workflows/ci.yml`) runs:
  - lint, typecheck, unit and contract tests, build, bundle guard;
  - PostgreSQL 17 integration;
  - browser tests;
  - gitleaks;
  - `pnpm audit`.

  Actions are pinned by commit SHA, and CI uses no secrets.

- **Environment separation:** every service sets `APP_ENV`. A database must carry the
  same `billing.environment` marker, or `/health/ready` fails and migrations refuse to
  run.
- **Migrations to staging** run only through the approval-gated **Migrate staging**
  workflow. The migration identity is never given to a service.
- **Node version:** every runtime uses Node 26.14.0 (`NODE_VERSION` on Render, 26.x on
  Vercel, `node-version-file: .nvmrc` in CI).

## Plain-language guide

New to the project or not technical? Read
[docs/guides/IMP-01-explained-simply.md](docs/guides/IMP-01-explained-simply.md) and
[docs/guides/IMP-02-explained-simply.md](docs/guides/IMP-02-explained-simply.md) and
[docs/guides/IMP-03-04-05-explained-simply.md](docs/guides/IMP-03-04-05-explained-simply.md),
[docs/guides/IMP-06-07-explained-simply.md](docs/guides/IMP-06-07-explained-simply.md)
[docs/guides/IMP-08-10-explained-simply.md](docs/guides/IMP-08-10-explained-simply.md)
and [docs/guides/IMP-12-20-explained-simply.md](docs/guides/IMP-12-20-explained-simply.md).

## Contributing

Read [`AGENTS.md`](AGENTS.md) for the rules that apply to every contributor, human or
AI agent. Use one IMP task per branch. Reference the task, SR/NFR and AT IDs in the PR.
`pnpm ci:local` must pass.
