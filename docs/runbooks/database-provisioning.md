# Runbook: database provisioning (staging and production)

- **Status:** DRAFT (IMP-02). Not yet executed on any shared environment. Execution needs
  engineering-lead approval and, for production, the R3/R6 release gates (IMP-007 §16).
- **Applies to:** Supabase PostgreSQL 17 projects for staging and production.
  Local and test databases are provisioned automatically by `pnpm db:up` and the
  integration-test harness. Do **not** use those tools on shared environments; they
  refuse to anyway, because the database is not marked `local` or `test`.
- **Traces:** BSD-006 §02, §26; SRS §15 (SR-X01, SR-X03); IMP-007 §05.

## Identity model

| Login role         | Used by                                  | Privileges                                                                            |
| ------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `billing_migrator` | CI/CD migration step only (`DIRECT_URL`) | Owns schema `billing` and every object in it. The only identity that runs DDL.        |
| `billing_api`      | API service (`DATABASE_URL`)             | `USAGE` on `billing`, plus per-table grants from migrations (`grants.manifest.json`). |
| `billing_worker`   | Worker service (`WORKER_DATABASE_URL`)   | Same model as the API, with its own grants.                                           |
| `billing_support`  | Read-only operational support            | `USAGE` plus explicit `SELECT` grants only. Sessions default to read-only.            |

All four roles are `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`.
Supabase's `anon` and `authenticated` roles (browser/API gateway) receive **nothing**.

## One-time provisioning (privileged operator, per environment)

Run as the project's `postgres` role, via the Supabase SQL editor or `psql` over TLS.
Generate each password with a secrets generator (32 or more random characters), and
store it directly in the environment's secret store. Never put it in chat, tickets or
the repository.

```sql
-- 1. Roles (replace each :'password' with a psql variable or a secure paste)
CREATE ROLE billing_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'migrator_password';
CREATE ROLE billing_api      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'api_password';
CREATE ROLE billing_worker   LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'worker_password';
CREATE ROLE billing_support  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'support_password';

-- 2. Connect privilege on this database only
GRANT CONNECT ON DATABASE postgres TO billing_migrator, billing_api, billing_worker, billing_support;

-- 3. The private schema, owned by the migration identity
CREATE SCHEMA billing AUTHORIZATION billing_migrator;

-- 4. Defense in depth for the support identity
ALTER ROLE billing_support IN DATABASE postgres SET default_transaction_read_only = on;

-- 5. Environment marker (IMP-05): 'staging' on the staging project, 'production' on production.
--    Services report not-ready and deploy migrations refuse to run unless APP_ENV matches.
--    Reseed/reset tooling only ever accepts 'local' or 'test', so it refuses both.
ALTER DATABASE postgres SET billing.environment = 'staging';
```

Then:

1. **Do not expose the schema.** In Supabase **Settings → API → Exposed schemas**, make
   sure `billing` is _not_ listed. The Data API must never serve it.
2. **Apply migrations** with the protected GitHub workflow
   `.github/workflows/migrate-staging.yml` (environment `staging`, required reviewers).
   It runs `deploy-migrate` with `APP_ENV=staging` and the `DIRECT_URL` environment
   secret: the migrator through the Supabase **session pooler (port 5432)** or the
   direct connection. Never use the transaction pooler. `deploy-migrate` refuses
   unless the database is marked `staging`.
3. **Configure services** with runtime URLs over TLS (`?sslmode=require`).
   - **API `DATABASE_URL`:** `billing_api`, using the transaction pooler (port 6543).
   - Set `APP_ENV=staging` (or `production`) on every service.
   - **Worker `WORKER_DATABASE_URL`:** `billing_worker`.
   - Services refuse to start if given the migrator identity, or a remote URL without TLS.
4. **Verify:** `GET /health/ready` on both services reports `database: ok` and
   `environment: ok`.

## Verification queries (read-only)

```sql
-- Owner of the schema and of every object in it must be billing_migrator
SELECT nspname, pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'billing';
SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'billing' AND pg_get_userbyid(c.relowner) <> 'billing_migrator';  -- expect 0 rows

-- Browser roles have no access
SELECT has_schema_privilege('anon', 'billing', 'USAGE'),
       has_schema_privilege('authenticated', 'billing', 'USAGE');                      -- expect false, false

-- Runtime roles cannot create objects
SELECT has_schema_privilege('billing_api', 'billing', 'CREATE');                        -- expect false
```

Compare relation privileges with `database/grants.manifest.json`. The integration test
"privileges match the reviewed grants manifest" contains the exact query.

## Rotation and revocation

- **Rotate** a password with `ALTER ROLE … PASSWORD …` and update the secret store in the
  same change window, then restart the service.
- **Emergency revoke:** `ALTER ROLE billing_api NOLOGIN;` stops new API connections
  immediately. Existing sessions end when they are terminated with `pg_terminate_backend`.

## Open items (IMP-05)

- Confirm Supabase plan limits for connections, and size the pools: API `max=5`,
  worker `max=3` by default.
- Decide whether the migration identity's credentials live only in CI, rather than in
  any runtime environment. Recommended: CI only.
- Automate the verification queries as a post-deploy check.
