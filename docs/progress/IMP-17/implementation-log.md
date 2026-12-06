# IMP-17: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- Lifecycle module and routes. The invoice responses now include number, issue/cancel
  times, submitter, history, PDF state and IRP state.
- Snapshot totals are shown for issued invoices (never a recalculation).
- Found and fixed: an "inconsistent parameter types" error in the issue update
  (PostgreSQL), caught by the first test run.
