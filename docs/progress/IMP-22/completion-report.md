# IMP-22: Payments screens (S-11)

**Status: Implemented, verified locally (automated), awaiting review and your manual test.**
_Not Done._ Not committed (branch `feature/imp-21-payments` (carries the uncommitted IMP-12 to IMP-20 work)).

**Acceptance:** "Wrong client/currency rejected, no negative balance, reverse reason and
audit visible" (SR-08; AT-12/13/22/26). **Met** (server rules from IMP-21, shown in the
screens).

**Built:**

- Payments list.
- Record payment: client, amount, currency, date, method, reference; the client's unpaid
  invoices in that currency with "Full" buttons; the excess stays unapplied.
- Payment detail: summary (received / applied / unapplied), allocations, a duplicate
  warning, and "Reverse" with a reason (shown afterwards with who and when).

**Tests:** screen tests (record with allocations and an Idempotency-Key; a reversal needs
a reason; staff are denied) and browser tests (axe and 320px for list, detail and form).

**Found and fixed:** an in-text invoice link was distinguishable by colour only
(accessibility).
