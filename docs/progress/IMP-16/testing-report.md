# IMP-16: Testing report

Full `pnpm ci:local` on 2026-12-03: **ALL CI CHECKS PASSED**: 315 unit, 184 integration (97 database, 77 API, 10 worker), 73 browser passed / 3 skipped, 2 production-build checks, bundle guard, gitleaks and audit clean. Summary: [IMP-20 evidence](../IMP-20/evidence/ci-local-summary.txt).

**Database lifecycle tests (8), on the real database:**

- Transitions follow the graph only.
- Content (header and lines) is frozen outside DRAFT, even for the owner.
- An issued invoice without a number or snapshot fails at commit.
- Numbers are unique per sequence, ordinal and registration/year, across types; scope
  must match; 16-character limit; never edited; VOID is final; never deleted.
- Snapshots must reconcile (total = taxable + tax; taxable = gross − discounts; FX needs
  a rate row) and are never updated or deleted.
- One approval per revision; returns need a reason; approvals and events are
  append-only.
- IRP evidence is required for REGISTERED and is immutable; the worker can only
  finalize lifecycle columns and can't write snapshots or approvals.
