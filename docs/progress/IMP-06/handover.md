# IMP-06: Handover

- **Adding a protected endpoint:**
  - guard it with `requirePermission('<code>')` (permission codes are seeded in
    M01b);
  - add `requireRecentAuth(REAUTH_MAX_AGE_MINUTES)` for risky changes;
  - audit mutations in the same transaction (`repo.audit` pattern).
- **New permissions** need a migration that inserts the code, maps it to roles, and is
  reviewed.
- **Bootstrap:** `pnpm admin:bootstrap -- --email <email> --name "<name>"`.
- **Supabase admin calls** happen only after the DB commit. Failures are audited
  (`*_failed`) and reported (an invitation returns `sent: false`).
- **Local Supabase settings** live in `.local/supabase.env` (`SUPABASE_URL` must be
  `https://<ref>.supabase.co`).
- **Never point the test harness at a server with a real database.** It now refuses,
  because role passwords are server-wide.
