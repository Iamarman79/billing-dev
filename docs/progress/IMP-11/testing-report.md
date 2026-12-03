# IMP-11: Testing report

| Suite                                                         | Result                                                                                                                                                            |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database integration (real PostgreSQL 17), 89                 | PASS. New: billing core (17) and jobs (7); the seed test now checks the TEST profiles; the privileges test confirms grants match the manifest.                    |
| API integration, 48                                           | PASS. New: idempotency (6).                                                                                                                                       |
| Unit, all packages, 259                                       | PASS (unchanged).                                                                                                                                                 |
| Production build, bundle guard, production browser checks (2) | PASS.                                                                                                                                                             |
| Secret scan, dependency audit                                 | PASS: no leaks, no known vulnerabilities.                                                                                                                         |
| Browser tests (dev build)                                     | **Not run.** Your own `pnpm dev` was using port 5173, and the test server refuses to start beside it. IMP-11 changes no web files; the suite passed on `ca395c9`. |

**What the new tests prove:**

- **Profile versions:** created as drafts; approval needs a coherent component set
  (taxable needs a rate, exempt/LUT charges none); GST and foreign VAT can't mix;
  approved profiles and their components are immutable even for the database owner;
  no overlapping approved versions (`23P01`); an end date can only be brought forward;
  retired is final.
- **Precision:** `12345678901234.123456` and `0.333333` stored exactly; 0.1 + 0.2 =
  0.300000; over 14 integer digits rejected (`22003`); rates exact to 12 decimals.
- **Foreign keys:** unknown currency rejected; clients, services and invoices with
  dependants can't be deleted, even by the owner (`23503`).
- **Invoices:** created as drafts; incomplete drafts allowed; the legal context is
  required to leave DRAFT; due ≥ issue; revisions never decrease; issued → cancelled
  only; cancelled final; archived clients and services refused.
- **Lines and taxes:** changeable only on drafts (insert, update and delete refused
  after); deferred reordering works; only approved profiles; tax code and rate must
  match the approved component of the line's own profile; tax totals reconcile at
  commit.
- **Documents (owner checks):** every document has an owner; a PDF needs its invoice;
  READY needs full metadata and is never overwritten; generations unique.
- **Export authorizations:** approval needs evidence; no overlaps; approved immutable.
- **Jobs (staged claim):** idempotent enqueue; 40 jobs and 5 concurrent workers → each
  claimed exactly once; `run_after` respected; an expired lease is reclaimed and the
  stale worker is fenced out of complete, extend and fail; backoff then FAILED;
  unknown outcomes and non-repeatable types → REVIEW; the API can't run jobs; support is
  read-only.
- **Idempotency:** replay returns the stored result without re-running; a different
  request → 409; keys scoped per person; a failed command leaves no record; 6
  concurrent duplicates → exactly one execution.
