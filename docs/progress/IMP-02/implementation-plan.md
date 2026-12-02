# IMP-02: Implementation plan

| Field                       | Value                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Task                        | IMP-02. Sprint 1 (E01), 3 days estimated                                                                                                    |
| Work (IMP-007 §06)          | "Create M01a private billing schema, roles/grants, migration runner, synthetic fixtures and isolated PostgreSQL integration harness."       |
| Depends on                  | IMP-01. It is implemented but awaiting review; the user authorized proceeding on 2026-12-02.                                                |
| Acceptance                  | "Clean migration + safe reseed; runtime cannot DDL; browser roles denied. SR-X01/03; AT-22/27."                                             |
| Sources                     | IMP-007 §04–05, §14, §17; BSD-006 §02, §20, §26; SRS §15 (SR-X01/X03); TRD-002 §02, §11                                                     |
| M01a contents (IMP-007 §05) | "Private billing schema, approved extensions, DB roles/grants, runtime vs migration credentials." Verification: "Clean apply; grants test." |

## Scope

**In scope**

1. `database/` workspace package (`@billing/database`). This matches the IMP-007 §04
   layout `database/{schema.prisma,migrations,seed}`.
2. Pinned PostgreSQL 17 (Supabase default) and Prisma 7.10.1, in ADR-0002.
3. Identities: `billing_migrator` (owner), `billing_api`, `billing_worker` and
   `billing_support`, plus provisioning for local/test and a runbook for shared
   environments.
4. The M01a migration: assert the private schema, revoke PUBLIC, give runtime roles
   USAGE only, revoke PUBLIC EXECUTE on future functions, and deny browser roles.
5. A grants manifest and tests that compare it with the live database.
6. The migration runner (`prisma migrate deploy` as the migrator) and local commands
   (`db:up/down/status/migrate:dev/seed:test/reset:local`).
7. A synthetic fixture framework (deterministic IDs, idempotent, transactional), guarded
   by the server-side `billing.environment` marker.
8. An isolated PostgreSQL integration harness: a throwaway cluster per run and a fresh
   database per file, or `TEST_DATABASE_ADMIN_URL` for CI.
9. Runtime wiring. The API and worker connect with their own identities, report a
   `database` readiness check, and fail safely. The status page shows the check, and
   `pnpm smoke` covers it.

**Out of scope**

| Item                                                                             | Owner               |
| -------------------------------------------------------------------------------- | ------------------- |
| Business tables (identity, roles, currencies, masters) and their fixtures (M01b) | IMP-06, IMP-08      |
| Prisma Client and generator                                                      | First models (M01b) |
| CI service container and staging/production provisioning                         | IMP-05              |
| Error envelope and contracts                                                     | IMP-03              |
| UI shell                                                                         | IMP-04              |

## Design rules

- The migrator lacks CREATEROLE and database CREATE. Provisioning creates the roles
  and schema; migrations do everything inside the schema.
- No default table privileges. Every grant is explicit, listed in the manifest and
  checked by tests.
- Reseed is guarded by the persisted database marker, not by environment variables
  alone.
- Health output carries status only. Logs carry SQLSTATE or errno only. Passwords never
  appear in output.

## Verification plan

| #     | Check                                                                                                                                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1–V3 | Frozen install, `pnpm check`, `pnpm build` in a clean copy                                                                                                       |
| V4    | `pnpm test:integration`: clean apply, idempotency, ownership, runtime cannot DDL/DML, browser roles denied, manifest equality, reseed safety, runtime connection |
| V5    | Local database lifecycle commands                                                                                                                                |
| V6    | Services connected, `pnpm smoke`                                                                                                                                 |
| V7    | Database outage and recovery                                                                                                                                     |
| V8    | Built output connects                                                                                                                                            |
| V9    | No secrets in logs                                                                                                                                               |
