# IMP-05: Implementation plan

| Field      | Value                                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-05. Sprint 1 (E01), 3 days estimated                                                                        |
| Work       | "Configure CI, secret scanning, dev/staging environments, preview deployment and provider compatibility spike." |
| Depends on | IMP-01, IMP-02 (both implemented, awaiting review). The user authorized proceeding on 2026-12-02.               |
| Acceptance | "PR checks pass; environment separation tested; no production secrets or client data. TR-13/14; AT-25/27."      |
| Sources    | IMP-007 §15 (pipeline stages, environment matrix); TRD-002 TR-13; BSD-006 §02                                   |

## Constraints found at the start

- There is **no git remote and no GitHub CLI**, and no Render, Vercel or Supabase
  accounts. The workflows and configs can be written and validated locally, but not run
  on the providers.
- Docker isn't running locally, so `act` (local GitHub Actions) isn't available.

## Scope

1. **CI** `.github/workflows/ci.yml`:
   - quality (check, build, bundle guard);
   - PostgreSQL 17 integration via `TEST_DATABASE_ADMIN_URL`;
   - e2e (dev build and production build);
   - gitleaks (history and files);
   - `pnpm audit`.

   Actions are pinned by SHA (3-day gate), the PostgreSQL image by digest, and gitleaks
   by SHA-256. Read-only permissions, no secrets. Plus `pnpm ci:local`, which mirrors
   the same jobs.

2. **Secret scanning:** `.gitleaks.toml` and `pnpm scan:secrets`, scanning committable
   files plus git history.
3. **Environment separation:**
   - `APP_ENV` must equal the database's `billing.environment` marker; services report
     not-ready otherwise;
   - `deploy-migrate` refuses on a mismatch;
   - production mode requires `APP_ENV=staging` or `production`.
4. **Staging and preview configuration:**
   - `render.yaml` (staging API and worker; no migrator credential on services);
   - `.github/workflows/migrate-staging.yml` (manual, environment-gated);
   - `apps/web/vercel.json` (SPA, security headers, bundle guard in the build);
   - `vite preview` serves the same headers, and a production-build browser suite runs
     under them.
5. **Provider spike:** `docs/decisions/SPIKE-01-provider-compatibility.md`.
6. **Runbooks:** `docs/runbooks/environments.md`, plus the provisioning runbook updated
   with the markers and the pooler guidance.
