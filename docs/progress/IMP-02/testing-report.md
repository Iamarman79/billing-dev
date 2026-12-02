# IMP-02: Testing report

| Field       | Value                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date (UTC)  | 2026-12-02T12:38Z (final clean-copy run)                                                                                                                                                                |
| Environment | macOS Darwin arm64; Node 26.14.0; pnpm 12.24.0; PostgreSQL 17.12 (Homebrew keg-only)                                                                                                                    |
| Method      | Clean copy of the working tree (files git would carry), its own local database on port 54339, services on alternative ports. Script: [`evidence/verify-clean-clone.sh`](evidence/verify-clean-clone.sh) |
| Raw output  | [`evidence/final-verification-2026-12-02.txt`](evidence/final-verification-2026-12-02.txt); test names: [`evidence/integration-tests-2026-12-02.txt`](evidence/integration-tests-2026-12-02.txt)        |
| Data        | Synthetic only. Every database was private and throwaway, or the local dev database. No shared or remote database was touched.                                                                          |

## Results

| ID  | Check                                                                            | Result | Evidence                                                                                                             |
| --- | -------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------- |
| V1  | `pnpm install --frozen-lockfile`                                                 | PASS   | Supply-chain policy passes                                                                                           |
| V2  | `pnpm check`                                                                     | PASS   | **48/48** unit tests (shared 8, web 6, database 12, worker 11, API 11); lint and format clean                        |
| V3  | `pnpm build`                                                                     | PASS   | 5/5 workspaces                                                                                                       |
| V4  | `pnpm test:integration`                                                          | PASS   | **38/38** against a real PostgreSQL 17.12, about 15 s                                                                |
| V5  | `db:up` (twice), `db:status`, `db:migrate:dev`, `db:seed:test`, `db:reset:local` | PASS   | Idempotent `up`; status lists M01a; reset rebuilds and reseeds; `.local` is mode 0700/0600 and git-ignored           |
| V6  | `pnpm dev` + `pnpm smoke`                                                        | PASS   | **11/11**, including "API/Worker is connected to the database"                                                       |
| V7  | Database stopped, then restarted, while services run                             | PASS   | Down: API and worker 503 with `database: unavailable`, logs show only `ECONNREFUSED`. Back: 200 `ok` with no restart |
| V8  | Built output (`node dist`)                                                       | PASS   | API and worker readiness `database: ok`                                                                              |
| V9  | Secrets in logs                                                                  | PASS   | 0 occurrences of any generated password across check, build, integration and dev logs                                |

## Acceptance mapping

| Acceptance clause                                    | Tests                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Clean migration**                                  | "applies every migration to a clean, provisioned database"; "is a no-op when re-applied"; ownership; history in the private schema; clean-copy V5                                                                                                                                                                                                                  |
| **Safe reseed**                                      | "runs on a database marked test"; "deterministic and idempotent" (3 reseeds produce identical rows, and a non-fixture row is untouched); "rolls back every change when any fixture set fails"; refuses `NODE_ENV=production`; refuses unset, production and staging markers; "cannot be fooled by setting the marker in the session"                               |
| **Runtime cannot DDL**                               | For each of `billing_api`, `billing_worker` and `billing_support`: cannot CREATE TABLE/VIEW/FUNCTION/SCHEMA in `billing` or `public`; cannot ALTER, DROP or TRUNCATE; cannot `DROP SCHEMA`; cannot change its own role or `SET ROLE` to the migrator. The migration runner fails with any runtime identity. The API and worker refuse a migrator URL (unit tests). |
| **Browser roles denied**                             | `anon` and `authenticated` are created to emulate Supabase. A leaked `USAGE` grant is planted before migration; after migration both have no USAGE and no CREATE.                                                                                                                                                                                                  |
| SR-X01 (restrict DB credentials; no secrets in logs) | Separate identities; no superuser, createdb, createrole, replication or bypassrls; no runtime data access unless granted; passwords redacted in migration output; the readiness check exposes codes only (wrong password → `28P01`); production requires TLS (unit tests)                                                                                          |
| SR-X03 (restrict deletes)                            | No DELETE or TRUNCATE without an explicit grant; manifest equality test                                                                                                                                                                                                                                                                                            |

## Not run, or limited

| Item                                                          | Reason                                                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| CI run, CI service container (`TEST_DATABASE_ADMIN_URL` path) | IMP-05. That code path exists but has not been exercised.                                                                             |
| Supabase staging/production provisioning                      | Not authorized or available. The runbook is a draft and has not been executed.                                                        |
| Real Supabase role behaviour                                  | `anon` and `authenticated` were emulated with plain NOLOGIN roles. Supabase's own default privileges on `public` were not reproduced. |
| Upgrade migration from a previous release                     | Only one migration exists. Upgrade rehearsal starts with M01b.                                                                        |
| Linux                                                         | Verified on macOS arm64 only.                                                                                                         |
| Your running `pnpm start`                                     | It still runs the pre-IMP-02 build (started 17:02). Restart it to test IMP-02.                                                        |
| Browser rendering of the new status card                      | Checked through HTTP and unit tests (labels); not visually inspected in a browser.                                                    |
