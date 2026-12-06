# IMP-15: Implementation plan

| Field      | Value                                                                                                           |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-15. Sprint 3 (E03), 3 days estimated                                                                        |
| Work       | "S-07/08 invoice list/editor, 60/40 preview, autosave states, currency/line controls and conflict recovery."    |
| Depends on | IMP-04, IMP-10, IMP-14                                                                                          |
| Acceptance | "200-line editor; server totals, safe unsaved state, no local sensitive persistence. SR-04/05/09; AT-04/18/26." |

## Scope

- **S-07 list:** official numbers, state filter, server totals, Load more.
- **S-08 editor:** create-once (Idempotency-Key); client picker with return-to-draft;
  dates, mode, currency, place of supply, registration; up to 200 lines (add from
  service, custom, reorder, remove, discount, tax rule); invoice discount, bank,
  reference, notes; export/FX section; 60/40 layout with server totals and blockers.
- **Autosave:** saved, unsaved, saving, conflict and error states. Conflict recovery
  lets you load theirs or keep yours. The browser warns before leaving with unsaved
  work. Nothing is stored in the browser.
- Read-only `GET /invoices/options` so Staff can pick approved rules and registrations.
