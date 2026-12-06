# IMP-17: Testing report

Full `pnpm ci:local` on 2026-12-03: **ALL CI CHECKS PASSED**: 315 unit, 184 integration (97 database, 77 API, 10 worker), 73 browser passed / 3 skipped, 2 production-build checks, bundle guard, gitleaks and audit clean. Summary: [IMP-20 evidence](../IMP-20/evidence/ci-local-summary.txt).

**API lifecycle tests (17, plus document and job tests in the same file):**

- Only complete drafts are submitted, then they're frozen.
- Maker-checker: Staff can't approve, and a Finance user can't approve their own; another
  can.
- A return needs a reason; an approval for an old revision gets 409.
- Reopen revokes the approval and bumps the revision.
- Issue: needs an Idempotency-Key; number `INV/<yy-yy>/0001`; snapshot payload and total
  11,800.000000; one PDF job; a replay gives the same number.
- Issued invoices are frozen and can't be issued twice; the sequence advanced once.
- **8 concurrent issue requests** for one invoice → one number. **5 invoices issued
  concurrently** → 5 distinct, consecutive numbers.
- Issue is refused when a rule was retired after approval.
- E-invoicing → STATUTORY_PENDING, number RESERVED, IRP job, no PDF; cancellation
  refused.
- Only Finance/Admin issue.
- Cancel within 24 hours voids the number (never reused); after 24 hours it's refused.
- History and audit trail are exact.
