# IMP-23: Dashboard and collection status (S-03/S-07)

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed (branch `feature/imp-21-payments` (carries the uncommitted IMP-12 to IMP-20 work)).

**Acceptance:** "Reconcile P0 billed/collected/overdue with ledger; no mixing currencies"
(SR-09/10; AT-20/21). **Met**: a test checks billed − collected = outstanding against the
ledger, and that USD stays separate from INR.

**Built:**

- `GET /dashboard`:
  - per currency: billed (issued this financial year), collected (net allocations this
    year), outstanding, overdue and count;
  - work queues: drafts, awaiting approval, ready to issue, failed PDFs;
  - recent invoices.
- The dashboard screen. Figures show "Not available" (never ₹0) when they can't load or
  for test sessions.

**Note:** "authorized audit read" was already delivered by the Activity screen (IMP-07).
