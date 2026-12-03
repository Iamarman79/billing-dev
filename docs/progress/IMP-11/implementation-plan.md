# IMP-11: Implementation plan

| Field      | Value                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-11. Sprint 3 (E03), 3 days estimated                                                                                         |
| Work       | "M02a invoice header, lines, tax components, tax profile versions, FX/export data; early M04a idempotency/jobs/docs primitives." |
| Depends on | IMP-02, IMP-08, IMP-09                                                                                                           |
| Acceptance | "FKs, precision and profile version tests; staged job claim and owner checks. SR-04/05/X02; AT-04/05/23."                        |

## Scope

- **Migration `20261204090000_m02a_billing_core`** (new; earlier migrations untouched):
  - `tax_profiles` and `tax_profile_components`, versioned DRAFT → APPROVED → RETIRED.
    Approved rows are immutable; no overlapping approved versions per key (locked
    publishing, DB-06). GST and foreign VAT codes can't be mixed.
  - `export_authorizations` (LUT/bond; approval needs evidence; no overlaps).
  - `exchange_rates`: immutable approved observations, `numeric(24,12)`.
  - `invoices`, `invoice_items`, `invoice_taxes`: money `numeric(20,6)`, rates
    `numeric(12,6)`. Lines change only on drafts; taxes copy the approved component;
    line tax totals reconcile at commit; archived clients and services refused.
  - `documents`: always owned; READY files never overwritten.
  - `jobs` and `idempotency_records`.
  - `services.tax_profile_id`, `tax_registrations.registration_evidence_id`.
- **Job primitives** (`@billing/database`): enqueue (outbox), claim with SKIP LOCKED and
  a lease token, heartbeat, complete/fail with token fencing, backoff, review routing,
  lease reclaim.
- **Idempotency helper** (API): canonical request hash, `Idempotency-Key` parsing,
  `runIdempotent` inside the command's transaction.
- **Synthetic seed:** TEST-only tax profiles and a TEST exchange rate.
- **Out of scope:** calculation (IMP-12), tax strategy and settings screens for tax
  profiles/rates (IMP-13), draft API (IMP-14), snapshots/number registry (IMP-16),
  the worker loop and handlers (IMP-18), templates (IMP-19).
