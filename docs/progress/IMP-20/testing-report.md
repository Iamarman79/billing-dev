# IMP-20: Testing report

Full `pnpm ci:local` on 2026-12-03: **ALL CI CHECKS PASSED**: 315 unit, 184 integration (97 database, 77 API, 10 worker), 73 browser passed / 3 skipped, 2 production-build checks, bundle guard, gitleaks and audit clean. Summary: [IMP-20 evidence](../IMP-20/evidence/ci-local-summary.txt).

**Screen tests:**

- Maker-checker: the preparer sees why they can't approve.
- Approve sends the exact revision; Return needs a reason.
- Issue confirmation sends an Idempotency-Key and shows the number.
- Lifecycle, IRP and PDF appear as separate states, with an explanation while the IRP is
  pending.
- Download asks for a signed link, then opens it.

**Browser (axe + 320px), plus issue dialog focus:** clean at both sizes.

**Not run:** your end-to-end walk-through with the worker producing a real PDF in your
running app (steps in the guide).
