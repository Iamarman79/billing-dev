# IMP-16: Implementation plan

| Field      | Value                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Task       | IMP-16. Sprint 4 (E04), 3 days estimated                                                                                       |
| Work       | "M02b approval/events, sequence registry, snapshot, IRP records; early M05a immutable triggers, grants and integrity indexes." |
| Depends on | IMP-11, IMP-14                                                                                                                 |
| Acceptance | "Constraints present on actual DB; frozen rows resist runtime updates; reservations unique. SR-06/X03; AT-09/10/21/22."        |

## Scope

- Migration `20261206090000_m02b_lifecycle`:
  - `invoice_approvals` (one APPROVE per revision; reasons for RETURN and REVOKE);
  - `invoice_events` (append-only);
  - `document_numbers` (unique per sequence/ordinal and registration/year/number;
    scope matches its sequence; at most 16 characters; never changed or deleted;
    RESERVED → ISSUED → VOID);
  - `invoice_snapshots` (one per invoice, totals reconcile, FX rules; never changed);
  - `invoice_registrations` and `registration_events` (IRP evidence immutable once
    registered);
  - `tax_registrations.einvoicing_required`.
- The invoice guard now allows only the SRS-005 §08 transitions, and freezes content
  outside DRAFT. A deferred check ensures an issued invoice has its number and snapshot.
- Grants: the worker can change only the lifecycle columns, the number state and the
  registration. The API may requeue reviewed jobs (column grant).
