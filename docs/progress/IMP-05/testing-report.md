# IMP-05: Testing report

This is also the final verification for IMP-03 and IMP-04.

| Field       | Value                                                                                                                                                                                                                 |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date (UTC)  | 2026-12-02T13:32Z                                                                                                                                                                                                     |
| Environment | macOS arm64; Node 26.14.0; pnpm 12.24.0; PostgreSQL 17.12; Chromium headless 159; gitleaks 8.30.1; actionlint 1.7.12                                                                                                  |
| Method      | A clean copy turned into a throwaway one-commit git repository (behaves like a fresh clone), its own DB on port 54339, alternative ports. Script: [`evidence/verify-clean-clone.sh`](evidence/verify-clean-clone.sh). |
| Raw output  | [`evidence/final-verification-2026-12-02.txt`](evidence/final-verification-2026-12-02.txt), [`evidence/browser-tests-2026-12-02.txt`](evidence/browser-tests-2026-12-02.txt)                                          |

## Results

| ID  | Check                                                           | Result                                                                                                                                                                                                                       |
| --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1  | `actionlint` on both workflows                                  | PASS                                                                                                                                                                                                                         |
| V2  | **`pnpm ci:local`**, the same jobs as `ci.yml`                  | **ALL CI CHECKS PASSED**                                                                                                                                                                                                     |
| V2a | Install (frozen) and supply-chain policy                        | PASS                                                                                                                                                                                                                         |
| V2b | `pnpm check` (lint, format, typecheck, unit and contract tests) | PASS: **204** tests (shared 8, validation 26, database 16, worker 11, API 40, web 103)                                                                                                                                       |
| V2c | Build and `check:bundle`                                        | PASS                                                                                                                                                                                                                         |
| V2d | Integration on PostgreSQL 17                                    | PASS: **42**                                                                                                                                                                                                                 |
| V2e | Browser tests, dev build (320px and 1440px)                     | PASS: **43** (3 skipped by design: desktop-only tests at 320px and vice versa)                                                                                                                                               |
| V2f | Browser tests, production build under production headers        | PASS: **2**                                                                                                                                                                                                                  |
| V2g | gitleaks: files and git history                                 | PASS: no leaks                                                                                                                                                                                                               |
| V2h | `pnpm audit --prod --audit-level high`                          | PASS: no known vulnerabilities                                                                                                                                                                                               |
| V3  | Negative tests                                                  | Planted AWS-style key: scan **fails** (exit 1). Planted DB URL in the bundle: guard **fails** (exit 1).                                                                                                                      |
| V4  | Live services (dev)                                             | API and worker readiness show `database` and `environment` ok. `/api/v1/openapi.json` → 200 (OpenAPI 3.1.0). `/api/v1/invoices` without a token → 401 `AUTH_REQUIRED` envelope, also through the web proxy. Smoke **11/11**. |
| V5  | **Environment separation, live**                                | API with `APP_ENV=test` against the DB marked `local` → `/health/ready` **503**, `environment: unavailable`. The log shows only `ENVIRONMENT_MISMATCH`.                                                                      |
| V6  | Deploy migration against a mismatched target                    | Refused: "database is marked "local" but APP_ENV is "staging""                                                                                                                                                               |
| V7  | Cleanup                                                         | 0 leftover listeners                                                                                                                                                                                                         |

Earlier the same day, the `TEST_DATABASE_ADMIN_URL` (CI service-container) path ran
against a separate PostgreSQL 17 server: 42/42 integration tests passed. This closes the
gap noted in the IMP-02 report.

## Acceptance mapping

| Clause                               | Evidence                                                                                                                                                                                            |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR checks pass                       | V2 (local emulation of every CI job), V1 (workflow lint). **Not yet run on GitHub: no repository exists.**                                                                                          |
| Environment separation tested        | Integration `environment.test.ts` (marker match/mismatch/unset, session spoofing, deploy-migrate refusal), unit `APP_ENV` rules, V5, V6                                                             |
| No production secrets or client data | CI uses no secrets; gitleaks is clean on files and history; negative test; bundle guard; synthetic data only; `render.yaml` secrets are `sync: false`; the migrator credential is never on services |

## Not run, or blocked

| Item                                                                                           | Reason                                                                                           |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A real GitHub Actions run                                                                      | No GitHub repository, remote or CLI. The workflow passes `actionlint` and every job ran locally. |
| Render, Vercel and Supabase staging, preview deployment                                        | No accounts (D05). Configs are written and validated as files only.                              |
| Linux CI runner specifics (`playwright install --with-deps`, the PostgreSQL service container) | Need a real CI run.                                                                              |
| The CSP on Vercel itself                                                                       | The same headers were tested locally through `vite preview`.                                     |
| AT-25 (recovery and availability)                                                              | Backups, restore and monitoring belong to IMP-24, IMP-38 and IMP-39.                             |
