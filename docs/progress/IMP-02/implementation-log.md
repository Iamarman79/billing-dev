# IMP-02: Implementation log

All work was done on 2026-12-02 in the local working tree. **Nothing was committed**,
because no commit was requested.

## 1. Discovery

- The user authorized IMP-02 ("go ahead with IMP-02"). IMP-01 is still awaiting review.
- Read IMP-007 §05 (M01a contents), BSD-006 §02 (ownership and access: separate
  owner/migrator, API runtime, worker and read-only support roles; no grants to
  anon/authenticated), §20 (Prisma mapping plus reviewed SQL), §26 (migration and seed
  strategy), and SRS §15 (SR-X01/X03, separate runtime/migration accounts).
- Machine: PostgreSQL 14.17 (Homebrew), not running. Docker installed but its daemon
  was not running.
- Supabase's current default is PostgreSQL 17 (source: supabase.com docs and changelog).

## 2. Toolchain

- Installed `postgresql@17` (17.12) with Homebrew. It is keg-only: it doesn't change
  PATH, starts no service and leaves PostgreSQL 14 untouched.
- Added `prisma` 7.10.1, `pg` 8.23.1 and `@types/pg` 8.23.1, all past the 3-day
  release-age gate. Prisma 7 supports Node `>=24`.
- **Lifecycle scripts:** pnpm blocked `prisma` and `@prisma/engines` scripts. I reviewed
  the code:
  - `prisma` preinstall only checks the Node version → **denied**.
  - `@prisma/engines` postinstall downloads the schema-engine binary from
    binaries.prisma.sh and verifies its SHA-256 → **allowed**, because migrations need
    it.
  - Both decisions are recorded in `pnpm-workspace.yaml` and ADR-0002.

## 3. Build

- `database/src`: `roles.ts`, `urls.ts` (parse, redact, TLS rule, runtime-URL rule),
  `bootstrap.ts`, `guards.ts`, `migrate.ts`, `seed.ts`, `runtime.ts` (pool, readiness
  check, error codes) and `cli.ts`.
- `database/src/testing`: a private cluster runner and per-file test databases, exported
  as `@billing/database/testing`.
- `database/prisma`: `schema.prisma` (multi-schema `billing`, no models yet),
  `migration_lock.toml`, and the M01a migration SQL. `database/prisma.config.ts` holds
  the Prisma 7 config; `grants.manifest.json` lists expected grants.
- API and worker: database config validation, runtime pool, `database` readiness check,
  and pool shutdown. Dev/start scripts load `.local/db.env` if present.
- Worker health server: accepts asynchronous checks, and a throwing check reports
  `unavailable`.
- Web: the status page reads `/health/ready` and lists checks in plain language
  ("Database: Connected"). A 503 with a valid payload counts as "reachable, not ready".
- `pnpm smoke`: two database checks and a WARN state (11 checks in total).
- Root scripts: `db:*` and `test:integration`. `.gitignore` excludes `.local/`.

## 4. Issues found and resolved

| #   | Issue                                                                                                                                                                             | Resolution                                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `prisma migrate deploy` failed with "permission denied for schema public": Prisma creates `_prisma_migrations` in the URL's schema (default `public`), which is correctly closed. | `runMigrations` sets `?schema=billing`, so the history table lives in the private schema (owned by the migrator, no runtime grants).                                 |
| 2   | Then "permission denied for database": `CREATE SCHEMA IF NOT EXISTS` needs database-level CREATE even when the schema exists.                                                     | Did not grant it (least privilege). Provisioning creates the schema. The migration **asserts** it exists and is migrator-owned, and fails loudly otherwise (tested). |
| 3   | 4 support-role tests failed with SQLSTATE 25006 (read-only transaction), not 42501: the read-only default masked the real control.                                                | Tests now switch read-only off for the session, as an attacker could, and prove the **grants** still deny everything.                                                |
| 4   | Worker typecheck failed: its health server only accepted synchronous checks.                                                                                                      | Async checks are supported, failures are contained, and a test was added.                                                                                            |
| 5   | 3 lint errors (redundant casts); the autofix left odd parentheses.                                                                                                                | Fixed and reformatted.                                                                                                                                               |
| 6   | **Clean-copy verification found:** `db:up` failed in a deep directory because the PostgreSQL Unix socket path was 157 bytes (macOS limit 103).                                    | Clusters are TCP-only (`unix_socket_directories=''`). Re-verified in the same deep path.                                                                             |
| 7   | The `db:status` version showed "?" (wrong column alias).                                                                                                                          | Fixed.                                                                                                                                                               |
| 8   | Your running `pnpm start` (from 17:02) was serving the pre-IMP-02 build, so smoke reported 2 FAILs against it. I was not permitted to stop your process.                          | Verified the new build on alternative ports instead (API 3001, worker 3101, web 5173). **You need to restart your copy.** See the handover.                          |

## 5. Not done

- No commit or PR.
- No CI (IMP-05).
- Staging and production were not provisioned. The runbook is a draft.
- No business tables or real fixture sets (M01b).
