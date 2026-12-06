# IMP-14: Handover

- **Editor (IMP-15):**
  - Create with `POST /invoices` and a fresh UUID `Idempotency-Key`.
  - Autosave with `PUT /invoices/{id}`, sending the whole draft and `expectedRevision`.
    On 409, reload and offer recovery.
  - Show `issues` beside fields (paths match the body).
  - Use `POST /invoices/preview` for live totals of unsaved edits.
  - Keep line `id`s from the response so lines stay stable.
- **Submit (IMP-17):** reuse `submitCheck` inside the transition transaction.
- **Settings gap:** tax rules, LUTs and exchange rates can't be created from the UI yet
  (see the IMP-13 handover).
