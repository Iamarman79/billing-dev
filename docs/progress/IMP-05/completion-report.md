# IMP-05: Completion report

**Status: Implemented, verified locally. Partly blocked on provider accounts.** _Not Done._

## Acceptance

> "PR checks pass; environment separation tested; no production secrets or client data. TR-13/14; AT-25/27."

| Clause                               | Verdict                                                                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR checks pass                       | **Met locally; blocked for GitHub.** Every CI job passes in a clean clone (`pnpm ci:local`), and the workflows lint clean. A real run needs a GitHub repository. |
| Environment separation tested        | **Met.** Code-enforced (marker equals `APP_ENV`) with integration, unit and live tests.                                                                          |
| No production secrets or client data | **Met.** No secrets in CI or the repository (gitleaks on files and history, with a negative test); synthetic data only.                                          |
| Dev/staging environments, preview    | **Dev: met. Staging and preview: configured, not provisioned** (blocked by D05 and the accounts).                                                                |
| Provider spike                       | **Desk research and local verification done** (SPIKE-01). Account-level checks are pending.                                                                      |

## Blockers (need you or the organisation)

1. A **GitHub repository**:
   - push the code once commits are authorized;
   - enable branch protection on `main` with required CI checks;
   - create a `staging` environment with required reviewers and the `DIRECT_URL` secret.
2. A **Supabase staging project** (PostgreSQL 17), provisioned with
   `docs/runbooks/database-provisioning.md`.
3. **Render** (plan and region, D05) and **Vercel** projects. Then replace the
   placeholders in `render.yaml` and `vercel.json` (API origin in the CSP).
4. The **preview-to-staging API access** decision (rewrite vs. preview-origin pattern);
   see the environments runbook.

## Pending approvals

- Engineering-lead review of CI, secret-scan policy and environment separation.
- Ops: D05 (plans, regions, backups).
