# IMP-17: Implementation plan

| Field      | Value                                                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-17. Sprint 4 (E04), 4 days estimated                                                                                                |
| Work       | "TX-01 submit/return/approve/issue/cancel commands, maker-checker, idempotency and lock ordering; audit/outbox atomic."                 |
| Depends on | IMP-12, IMP-13, IMP-16                                                                                                                  |
| Acceptance | "Concurrent issue returns one record; stale approval fails; no number reuse; cancellation only within approved rules. SR-06; AT-09/10." |

## Scope

- `apps/api/src/invoices/lifecycle.ts` and the routes: submit, return, approve, reopen,
  issue, cancel.
- **Approvals:** bind a content hash of the exact revision. Maker-checker: the creator or
  submitter can't approve (D03 #4).
- **Issue (TX-01):** lock client → invoice → sequence; revalidate the approved content
  and current rules; reserve the next number; freeze the snapshot (payload with
  supplier, recipient, lines, totals, FX, bank); queue the PDF (or IRP registration);
  events and audit; all in one transaction and idempotent.
- **Cancel:** issued and non-IRP invoices only, within 24 hours (pending D02); the number
  becomes VOID.
