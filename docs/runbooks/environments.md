# Runbook: environments and separation

- **Status:** DRAFT (IMP-05).
  - **Implemented and tested:** development and test (local); CI.
  - **Configured but not provisioned:** staging, preview.
  - **Not started:** production (IMP-39, after release gates).
- **Traces:** TRD-002 TR-13/14; IMP-007 §15 (environment matrix); NFR-03/04/09/10;
  AT-25/27.

## Environment matrix

|                  | Development                              | Test / CI                             | Preview (per PR)                          | Staging                                                                         | Production                                    |
| ---------------- | ---------------------------------------- | ------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------- |
| Web              | Vite dev `:5173`                         | Vite dev `:5179` (Playwright)         | Vercel preview                            | Vercel (staging project)                                                        | Vercel production                             |
| API / worker     | Local processes                          | Started by tests                      | — (uses staging API)                      | Render `billing-api-staging`, `billing-worker-staging` (`render.yaml`)          | Separate Render services (IMP-39)             |
| Database         | `pnpm db:up`: local PG17, marker `local` | Throwaway PG17 per run, marker `test` | —                                         | Supabase staging project, marker `staging`                                      | Private Supabase project, marker `production` |
| `APP_ENV`        | `local` (default)                        | `test`                                | —                                         | `staging`                                                                       | `production`                                  |
| Provider effects | None, or mocks                           | None                                  | None                                      | Sandbox + allowlist (later)                                                     | Approved live credentials only                |
| Secrets          | `.local/` (git-ignored, generated)       | None (throwaway container password)   | Vercel Preview env (public `VITE_*` only) | Render/Vercel env stores; `DIRECT_URL` only in the GitHub `staging` environment | Restricted protected stores                   |
| Data             | Synthetic                                | Synthetic                             | None                                      | Synthetic only, never client data                                               | Real, after R1–R6 gates                       |

## How separation is enforced (and tested)

| Control                                                                                                                                 | Where                                                    | Test                                            |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------- |
| Every database carries `billing.environment`. Services report **not ready** unless it equals `APP_ENV`.                                 | `createEnvironmentCheck` in the API and worker readiness | `database/test/integration/environment.test.ts` |
| Deploy migrations **refuse** unless the marker equals `APP_ENV` (a staging pipeline cannot migrate production).                         | `database/src/deploy-migrate.ts`                         | Same file                                       |
| Reseed and reset only run on `local`/`test` databases, read from the server rather than the session.                                    | `assertDisposableDatabase`                               | `seed.test.ts`                                  |
| Production processes must declare `APP_ENV=staging` or `production`. Staging and production values are refused outside production mode. | `parseAppEnvironment`                                    | Unit tests (database, API, worker)              |
| Runtime services never receive the migration identity, and refuse it if given.                                                          | Config validation; `render.yaml`                         | Unit tests                                      |
| TLS is required for remote databases in production.                                                                                     | `assertTlsForRemote`                                     | Unit tests                                      |
| Public web bundles contain no dev-only code or server secret names.                                                                     | `pnpm check:bundle` (also part of the Vercel build)      | Negative test with a planted leak               |
| CI holds **no secrets**. Secret scanning runs on every PR and push.                                                                     | `.github/workflows/ci.yml`, `.gitleaks.toml`             | `pnpm scan:secrets`                             |

## Variables per service

| Service            | Variable              | Development        | Staging                                                 | Notes               |
| ------------------ | --------------------- | ------------------ | ------------------------------------------------------- | ------------------- |
| API                | `APP_ENV`             | `local`            | `staging`                                               |                     |
| API                | `NODE_ENV`            | —                  | `production`                                            |                     |
| API                | `DATABASE_URL`        | `.local/db.env`    | Secret (`billing_api`, pooler :6543, `sslmode=require`) |                     |
| API                | `API_CURSOR_SECRET`   | Random per process | Generated by Render                                     |                     |
| API                | `API_CORS_ORIGINS`    | Empty (proxy)      | Staging web origin                                      | Exact origins only  |
| Worker             | `APP_ENV`, `NODE_ENV` | Defaults           | `staging`, `production`                                 |                     |
| Worker             | `WORKER_DATABASE_URL` | `.local/db.env`    | Secret (`billing_worker`)                               |                     |
| Migration workflow | `DIRECT_URL`          | `.local/db.env`    | GitHub environment secret                               | Never on a service  |
| Web                | `VITE_API_BASE_URL`   | Empty (proxy)      | Staging API origin                                      | **Public**          |
| Web                | `VITE_APP_ENV`        | —                  | `staging` / `preview`                                   | Header badge        |
| Web                | `VITE_RELEASE_SCOPE`  | `mvp`              | `mvp`                                                   | `v1` after P1 ships |

## Preview deployments

Vercel creates a preview for each pull request once the repository is connected.
Previews:

- build the same way as production (`vercel.json`, including `pnpm check:bundle`);
- set `VITE_APP_ENV=preview` and point to the **staging** API, never production;
- run without development test users, which exist only in dev builds, so protected
  pages go to sign-in until IMP-07.

**Open decision (D05/IMP-07):** preview URLs change per pull request, but the API only
allows exact CORS origins. Previews therefore cannot call the staging API cross-origin.
The options are:

1. A Vercel rewrite of `/api/*` to the staging API (same origin; needs a per-environment
   build config).
2. An allowlisted preview domain pattern on staging only.

## Release flow (target; IMP-39 finalises it)

1. A PR passes CI: quality, integration, e2e, secrets and dependencies.
2. Merge to `main`.
3. Run **Migrate staging** (approval required).
4. Deploy Render staging (`autoDeploy: false`).
5. Vercel deploys the staging web automatically.
6. Smoke test: `pnpm smoke` with `SMOKE_API_URL` and the related variables pointed at
   staging.
7. Production promotion follows IMP-007 §15/16 (R1–R6 gates, human approvals).

## What is NOT done (blocked on accounts and decisions)

The following need the user or the organisation to create and authorise them:

- the GitHub repository (with branch protection on `main` and the `staging` environment
  with reviewers);
- the Render account and services (plan and region: D05);
- the Vercel projects;
- the Supabase staging project.

No provider resource has been created and no deployment has been made.
