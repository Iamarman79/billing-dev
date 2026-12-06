# IMP-14: Implementation plan

| Field      | Value                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-14. Sprint 3 (E03), 3 days estimated                                                                            |
| Work       | "Draft API with revision, incomplete save, reorder and authoritative calculate; preview/submit validation schemas." |
| Depends on | IMP-03, IMP-09, IMP-11, IMP-12, IMP-13                                                                              |
| Acceptance | "Stale edit 409; incomplete draft saves, submit validation rejects; client defaults copied. SR-04; AT-03/04/18."    |

## Scope

- **Contracts:** `InvoiceDraftInput`/`Update`, `InvoiceDraft`, `InvoicePreview`,
  `InvoiceSummary`, `InvoiceQuery`, `SubmitCheck`; at most 200 lines; decimals as strings.
- **Endpoints:**
  - `GET /invoices` (keyset pages);
  - `POST /invoices` (Idempotency-Key; audited);
  - `GET` and `PUT /invoices/{id}` (whole-draft save with `expectedRevision`);
  - `POST /invoices/preview` (nothing stored);
  - `POST /invoices/{id}/validate` (submit validation).
- **Defaults:** client → currency, due date from terms, place of supply, mode; service →
  description, price, unit, SAC/HSN, tax rule; today's date and the single approved
  registration on create.
- **Server-side totals** stored on lines plus tax rows copied from approved components.
- **Out of scope:** submitting/approval/issue (IMP-17), the editor screen (IMP-15).
