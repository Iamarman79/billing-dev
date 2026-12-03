# IMP-11: Implementation log

2026-12-02, branch `feature/imp-11-billing-model` (from `feature/imp-06-07-identity`).
Not committed.

- **Migration** `database/prisma/migrations/20261204090000_m02a_billing_core/migration.sql`.
  Not applied to your local development database yet (see handover).
- **Grants manifest:** new tables. The only DELETE grants are on `invoice_items` and
  `invoice_taxes`, for removing lines from drafts; a trigger refuses it once the invoice
  leaves DRAFT. Needs the mandatory grants review.
- **`database/src/jobs.ts`:** `enqueueJob`, `claimJob`, `extendLease`, `completeJob`,
  `failJob`, `reclaimExpiredLeases`, `retryDelaySeconds`, `sanitizeErrorSummary`.
- **`database/src/seed.ts`:** `billingTestFixtures`: TEST-GST-18-INTRA (CGST 9 + SGST 9),
  TEST-GST-18-INTER (IGST 18), TEST-EXPORT-LUT-ZERO, TEST USD→INR 85, approved by a
  synthetic user with no role.
- **`apps/api/src/lib/idempotency.ts`:** `canonicalJson`, `requestHash`,
  `idempotencyKeyOf`, `runIdempotent`.
- **Found and fixed during testing:**
  - The tax reconciliation trigger couldn't be planned (one expression referenced both
    tables' columns). Split into branches.
  - The document key pattern exceeded PostgreSQL's regex repetition limit.
  - `failJob` sent a parameter PostgreSQL couldn't type. Cast explicitly.
