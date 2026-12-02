-- M01a: private billing schema and privilege baseline
-- IMP-02 | BSD-006 §02 (ownership and access), §26 (M01 foundation) | SR-X01, SR-X03 | AT-22, AT-27
--
-- Runs as billing_migrator (DIRECT_URL), which owns the schema and every object
-- created in it. Requires the roles created by database provisioning
-- (local/test: `pnpm db:up` / test harness; staging/production: runbook
-- docs/runbooks/database-provisioning.md).
--
-- Extensions: none required. gen_random_uuid() is built into PostgreSQL 13+, so the
-- approved-extension list for M01a is empty. Any extension needs a reviewed migration.

-- 1. The private schema is created by provisioning, owned by billing_migrator, so the
--    migrator never needs database-level CREATE (it cannot create other schemas).
--    Fail loudly if provisioning was skipped or ownership is wrong.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_namespace
     WHERE nspname = 'billing' AND pg_get_userbyid(nspowner) = current_user
  ) THEN
    RAISE EXCEPTION 'schema "billing" must exist and be owned by the migration identity (%); run database provisioning first', current_user;
  END IF;
END
$$;

COMMENT ON SCHEMA billing IS
  'Private billing schema (BSD-006). Never exposed to browser roles or a public API gateway.';

-- 2. Nobody receives anything implicitly.
REVOKE ALL ON SCHEMA billing FROM PUBLIC;

-- 3. Runtime and support identities may resolve objects, but hold no CREATE
--    privilege: they can never create, alter or drop anything (no DDL at runtime).
--    Table privileges are granted explicitly, table by table, in later migrations
--    and must match database/grants.manifest.json (checked by integration tests).
GRANT USAGE ON SCHEMA billing TO billing_api, billing_worker, billing_support;

-- 4. Functions and procedures this identity creates later are not executable by
--    PUBLIC (PostgreSQL's default is to allow it). Grant EXECUTE explicitly instead.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE USAGE ON TYPES FROM PUBLIC;

-- 5. Browser/provider roles (Supabase anon, authenticated) get nothing, even when
--    present. Skipped where the roles do not exist (local PostgreSQL).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA billing FROM %I', r);
    END IF;
  END LOOP;
END
$$;
