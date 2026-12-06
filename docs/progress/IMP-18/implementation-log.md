# IMP-18: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- `apps/worker/src/jobs/{processor,errors}.ts` and `apps/worker/src/irp/{adapter,register-handler}.ts`;
  wired into the worker loop. The mock IRP runs outside production; in production
  e-invoice jobs go to review ("IRP not configured").
- `apps/api/src/jobs/routes.ts` (`/jobs`, `/jobs/{id}`, `/jobs/{id}/retry`).
- Worker integration-test setup (real PostgreSQL), plus `@types/pg` for the worker.
- Grant: the worker may insert the first PDF document after registration.
