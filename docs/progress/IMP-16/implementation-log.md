# IMP-16: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed. Not yet applied to your local database.

- Migration and grants manifest (including column grants on `invoices`,
  `document_numbers` and `jobs`).
- Found and fixed: the database owner could still delete an unreferenced official
  number. A delete block now applies to everyone.
- Updated two earlier tests for the stricter rules: no jump from DRAFT to ISSUED; the
  API may requeue (but not run) jobs.
