# IMP-05: Implementation log

All work was done on 2026-12-02. Nothing is committed and nothing is deployed.

## Built

- `.github/workflows/ci.yml` (5 jobs) and `migrate-staging.yml`.
  - Pins: `actions/checkout` v7.0.1, `actions/setup-node` v7.1.0, `pnpm/action-setup`
    v6.1.1, `actions/upload-artifact` v7.0.2, all by commit SHA.
  - `setup-node` v7.2.0 was **rejected** because it was published that day, under the
    3-day policy.
- `.gitleaks.toml`, `scripts/scan-secrets.sh`, `scripts/ci-local.sh` and
  `scripts/check-web-bundle.js`.
- `database/src/environment.ts` (`parseAppEnvironment`, `createEnvironmentCheck`) and
  `database/src/deploy-migrate.ts` (`pnpm --filter @billing/database migrate:deploy`).
- API and worker: `APP_ENV` config and an `environment` readiness check. The worker
  health server now accepts multiple checks.
- `render.yaml`, `apps/web/vercel.json` (also mirrored by `vite preview`),
  `apps/web/playwright.prod.config.ts` and `e2e-prod/`.
- Docs: the environments runbook, SPIKE-01 and the provisioning runbook update.
- Local tools installed with Homebrew: `gitleaks` 8.30.1 and `actionlint` 1.7.12.

## Issues found and fixed

| #   | Issue                                                                                                                    | Fix                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | The first gitleaks run flagged `.local/db-credentials.json` (git-ignored, real local secrets) and two fixed test values. | The scan covers only committable files. The test values carry inline `gitleaks:allow` with a reason; no broad allowlist.       |
| 2   | Render's pre-deploy command would expose the migrator credential to the API's environment.                               | Migrations run from a protected GitHub workflow instead.                                                                       |
| 3   | The worker config edit landed in the wrong object (typecheck caught it).                                                 | Fixed.                                                                                                                         |
| 4   | Config tests needed `APP_ENV` for the production cases.                                                                  | Rewrote the API config test with a complete production fixture.                                                                |
| 5   | The deploy-migrate test imported from the index, which deliberately doesn't export the CLI.                              | Import directly.                                                                                                               |
| 6   | `vite preview` refused to start beside the user's running preview (Vite 8 command lock).                                 | The production-build suite uses `--bypass-lock` on its own port (4199).                                                        |
| 7   | **The clean-clone CI run failed on secrets.** The verification script's own planted fake AWS key was flagged.            | Marked `gitleaks:allow`; this shows the scanner works on committed content. Re-ran the whole verification: all CI checks pass. |
