# IMP-14: Testing report

Full `pnpm ci:local`: **ALL CI CHECKS PASSED** (2026-12-03): 295 unit, 147 integration
(89 database + 58 API), 63 browser passed / 3 skipped, 2 production-build checks,
gitleaks clean, audit clean. Summary in [evidence](evidence/ci-local-summary.txt).

**Draft API, real PostgreSQL + tokens (10 tests):**

- An empty draft saves (today's date and the only approved registration filled in) and
  lists its blockers; validate → 422.
- Idempotency-Key is required; a retry returns the same draft; a different body with
  the same key → 409.
- Client and service defaults are copied (currency, due date + 30-day terms, place of
  supply 27, GST mode, description, price, unit, tax rule); server totals are 11,800;
  stored tax rows are 900 + 900.
- Autosave bumps the revision; a stale save → 409 with the latest revision; a reload
  shows identical totals (AT-04/18). Exact figures checked: 2.5 × 1,999.99, 10% line
  discount, 0.01 document discount.
- Reorder and remove keep line ids.
- Validate → 200 when complete. Moving the place of supply to 29 with a CGST+SGST rule →
  422 `body.lines.0.taxProfileId` `wrong_split`.
- Preview calculates without storing anything.
- An archived client, an unknown rule, `1e3` and a due date before the invoice date are
  each refused with paths.
- A foreign client (USD) gets export mode and outside-India defaults, and is flagged
  for the INR service price, export evidence, a domestic rule and both FX rates.
- Viewers read and list but can't create or validate; paging returns every invoice
  exactly once.

**Contracts (3):** an empty draft is valid; 200/201-line cap; plain decimals only; date
order; revision required; unknown fields rejected.

**Not run:** a manual run through the API with your real sign-in. There is no editor
screen until IMP-15.
