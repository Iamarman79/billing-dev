# IMP-02: Handover

For the IMP-02 reviewer and for engineers on IMP-03, IMP-05 and IMP-06 onward.

## State (2026-12-02)

- Uncommitted working tree on `master`.
- The local dev database is **running** on 127.0.0.1:54329 (`.local/`). Stop it with
  `pnpm db:down`.
- ⚠️ The `pnpm start` that you launched at 17:02 is still serving the **pre-IMP-02
  build**. Press Ctrl-C in its terminal, then run `pnpm build && pnpm start` (or
  `pnpm dev`). `pnpm smoke` should then show 11/11.

## Everyday commands

```sh
pnpm db:up             # once per boot: start the local PostgreSQL 17, provision, migrate
pnpm dev               # services pick up .local/db.env automatically
pnpm smoke             # 11 checks, including the database
pnpm test:integration  # 38 DB tests on a private throwaway server (~15 s)
pnpm db:reset:local    # start the local DB from scratch
```

## Adding a table (IMP-06 onward): checklist

1. Add the model to `database/prisma/schema.prisma` with `@@schema("billing")`,
   `@map` and `@@map`, and native types (BSD-006 §20). Add the `prisma-client`
   generator, `@prisma/client` and `@prisma/adapter-pg` (pinned, past the 3-day gate).
2. Generate the migration in development only, against a throwaway database:
   `DIRECT_URL=<migrator URL> pnpm --filter @billing/database exec prisma migrate dev --create-only --name <name>`.
   This needs a shadow database; use a test cluster, never a shared database. Then
   hand-add the CHECK constraints, partial indexes and triggers.
3. **Grants:** add explicit `GRANT … ON billing.<table> TO billing_api …` statements in
   the same migration, **and** the same entries in `database/grants.manifest.json`.
   The tests fail if the two differ.
4. Fixtures: add a `FixtureSet` to `SYNTHETIC_FIXTURES` (`database/src/seed.ts`). Use
   `fixtureId(namespace, key)` and `INSERT … ON CONFLICT (id) DO UPDATE`.
5. Add integration tests that run as **runtime identities**, not only as the superuser.

## Notes for IMP-05 (CI)

- Run a PostgreSQL **17** service container and set `TEST_DATABASE_ADMIN_URL` to its
  superuser URL. Run `pnpm test:integration`. Files already run sequentially.
- The migration step runs `runMigrations(DIRECT_URL)` with the migrator's direct
  connection only. Keep the migrator credentials in CI and out of runtime environments.
- Follow `docs/runbooks/database-provisioning.md` once per Supabase project, and keep
  `billing` out of the exposed API schemas.
- `@prisma/engines` downloads its binary during install, so CI needs access to
  binaries.prisma.sh, or `PRISMA_ENGINES_MIRROR`.

## Known limitations

- Only the macOS arm64 path is verified. The `TEST_DATABASE_ADMIN_URL` path is
  untested.
- Supabase-specific behaviour (default privileges, pooler) is not reproduced locally.
- `anon` and `authenticated` are emulated.
