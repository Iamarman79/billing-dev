# IMP-05: Handover

## Daily use

| Command              | When                                                                                |
| -------------------- | ----------------------------------------------------------------------------------- |
| `pnpm ci:local`      | Before a PR: runs every CI job locally (about 3 minutes).                           |
| `pnpm scan:secrets`  | Scans committable files and git history for secrets.                                |
| `pnpm check:bundle`  | After `pnpm build`: the public web bundle must contain no dev-only code or secrets. |
| `pnpm test:e2e:prod` | After building the web app: the production build under production headers.          |

## First-time GitHub setup (after the code is pushed)

1. Settings → Branches: protect `main` and require these status checks: _Lint,
   typecheck, unit + contract tests, build_; _Database integration_; _Browser tests_;
   _Secret scan_; _Dependency audit_.
2. Settings → Environments: create `staging` with required reviewers and secret
   `DIRECT_URL` (migrator, session pooler :5432, `sslmode=require`).
3. Never add production credentials to CI.

## Staging bring-up order

1. Create the Supabase project. Follow the provisioning runbook, including
   `billing.environment = 'staging'`.
2. Run the **Migrate staging** workflow.
3. Create the Render services from `render.yaml` and enter the `sync: false` secrets.
   Deploy, and check that `/health/ready` reports `database` and `environment` ok.
4. Create the Vercel project with root `apps/web`, `VITE_API_BASE_URL` = the staging API
   and `VITE_APP_ENV=staging`. Update the CSP `connect-src` in `vercel.json`.
5. Run `SMOKE_API_URL=… SMOKE_WORKER_URL=… SMOKE_WEB_URL=… pnpm smoke`.

## Updating pinned actions

Update a SHA only to a release at least 3 days old. Write the tag in the comment. Run
`actionlint` afterwards.
