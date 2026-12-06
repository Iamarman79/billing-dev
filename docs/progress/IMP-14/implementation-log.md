# IMP-14: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- `packages/validation/src/invoices.ts` and OpenAPI paths for invoices; the contract
  is regenerated.
- `apps/api/src/invoices/{repository,routes}.ts`, wired in `server.ts`.
  - References are checked before anything is stored (unknown or archived client or
    service, unapproved rule, disabled currency, missing rate/LUT, unused bank account
    → 422 with a path).
  - Lines keep their ids; removed lines are deleted (drafts only); reordering uses the
    deferred unique key.
  - Totals and `issues` are recomputed on every read.
- API dependencies: `@billing/billing-engine`, `@billing/tax-engine` (workspace).
- Also this session: the test-user message fix (`e0c3a97`) for the "Authentication is
  required" report.
