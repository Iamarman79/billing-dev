# IMP-17: Handover

- Payments (IMP-21) must lock in the same order: client → invoices (sorted) → ….
- Credit notes reuse the same transaction shape with the CREDIT_NOTE sequence.
- `CANCELLATION_WINDOW_HOURS` in `lifecycle.ts` is the single place to change once D02 is
  decided.
