# IMP-18: Testing report

Full `pnpm ci:local` on 2026-12-03: **ALL CI CHECKS PASSED**: 315 unit, 184 integration (97 database, 77 API, 10 worker), 73 browser passed / 3 skipped, 2 production-build checks, bundle guard, gitleaks and audit clean. Summary: [IMP-20 evidence](../IMP-20/evidence/ci-local-summary.txt).

**Worker tests (real PostgreSQL), 6:**

- Register → issued with one PDF job; the event's actor is the system.
- A timeout after sending is reconciled: the retry looks it up and finds it; the IRP was
  called once; the IRN is the same; no PDF while pending.
- A rejection stops the job and keeps the invoice pending, with no PDF.
- An IRP that stays unavailable → REVIEW after 3 attempts.
- **Crash replay:** finalized, then crashed → lease expiry → REVIEW → requeued → no second
  registration, one PDF job, one ISSUED event.
- A heartbeat keeps a long job leased (no reclaim by another worker).

**API:** job review (Finance only; only REVIEW jobs requeue; audited).
