# ADR-0002: Database version, identities, migrations and test harness

- **Status:** Proposed. Awaiting engineering-lead review. Human review is mandatory for
  schema grants (IMP-007 §17).
- **Date:** 2026-12-02
- **Task:** IMP-02
- **Traces:** BSD-006 §02, §20, §26; SRS §15 (SR-X01, SR-X03); TRD-002 §02; IMP-007 §04–05;
  AT-22, AT-27

## Context

IMP-02 delivers M01a: the private billing schema, roles and grants, a migration runner,
synthetic fixtures and an isolated PostgreSQL integration harness. Acceptance: "Clean
migration + safe reseed; runtime cannot DDL; browser roles denied."

## Decisions

1. **PostgreSQL 17.** This is the current Supabase platform default. Tests run on
   17.12 (Homebrew keg-only `postgresql@17`, installed alongside the existing 14). The
   harness refuses other majors unless `PG_ALLOW_ANY_MAJOR=1` is set.
2. **Prisma 7.10.1** (`prisma` CLI), configured in `database/prisma.config.ts`,
   multi-schema `schemas = ["billing"]`. M01a defines no models, so the
   `prisma-client` generator, `@prisma/client` and `@prisma/adapter-pg` are deferred to
   the first models (M01b). Runtime health checks use `pg` 8.23.1 directly.
3. **Four identities.** `billing_migrator` owns the schema and all objects.
   `billing_api`, `billing_worker` and `billing_support` hold `USAGE` and explicit
   per-object grants only. There are **no default privileges** granting table access:
   every grant is written in a migration and listed in `database/grants.manifest.json`,
   and a test compares the live database with the manifest exactly.
4. **Provisioning is separate from migrations.** Creating roles and the schema needs
   CREATEROLE or database ownership, which the migrator deliberately lacks. For local
   and test databases this step is automated (`bootstrapDatabase`). Staging and
   production follow `docs/runbooks/database-provisioning.md`. The M01a migration then
   asserts that the schema exists and is owned by the migrator, and sets the privilege
   baseline.
5. **Prisma's history table lives in `billing`**, with no runtime grants. The `public`
   schema stays closed (`REVOKE CREATE ON SCHEMA public FROM PUBLIC`).
6. **Disposable-database marker.** `ALTER DATABASE … SET billing.environment = 'local'|'test'`.
   Reseed and reset read the persisted value from `pg_db_role_setting`, not the session
   value, and refuse otherwise. This also applies when `NODE_ENV=production`.
7. **Runtime safety in services.** The API and worker refuse the migrator identity,
   require their database URL in production, and require `sslmode=require` (or
   stricter) for remote hosts in production. Readiness reports `database` as
   `ok`, `degraded` (not configured, development only) or `unavailable`. It never
   includes error text, and logs only SQLSTATE or errno codes.
8. **Test harness.** By default, a private throwaway cluster (initdb in a temp directory,
   127.0.0.1, random port, SCRAM password auth, fsync off) is created for each
   integration run, with a fresh database for each test file. `TEST_DATABASE_ADMIN_URL`
   points the harness at an isolated CI service container instead. Files run
   sequentially because roles are cluster-wide.
9. **Lifecycle scripts.** `@prisma/engines` postinstall is **allowed**: it downloads the
   schema-engine binary from binaries.prisma.sh, verified by SHA-256, and migrations
   need it. `prisma` preinstall is **denied**: it only checks the Node version, which
   `engines` already enforces.

## Consequences

- Each new table requires a migration with explicit grants and a manifest update.
  Reviewers see every privilege change in one place.
- Shared environments need a one-time privileged provisioning step before the first
  migration (runbook).
- Local testing requires PostgreSQL 17 binaries. The error message explains how to
  install them.

## Open items

- Re-verify the Supabase major and minor version when the staging project is created
  (IMP-05).
- Decide on a pooler mode (transaction vs session) for the runtime connections once
  Prisma Client is introduced (M01b).
