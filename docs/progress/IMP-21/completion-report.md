# IMP-21: Payments ledger (M03a, TX-02)

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed (branch `feature/imp-21-payments` (carries the uncommitted IMP-12 to IMP-20 work)).

**Acceptance:** "10k fixture: 3k+2k leaves 5k; reversal restores 7k; no over-allocation or
second reversal" (SR-08/X03; AT-12/13). **Met**; that exact fixture is a test.

**Built:**

- Migration `20261209090000_m03a_payments`:
  - immutable `payments`;
  - append-only `payment_allocations` (APPLY/DEALLOCATE; a deallocation must mirror its
    original exactly);
  - full-only `payment_reversals`, once per payment;
  - `payment_balances` and `invoice_balances` views;
  - commit-time checks: no over-allocated payment, nothing left allocated after a
    reversal, no invoice paid beyond its total;
  - insert-only grants.
- API: `/payments` (record with Idempotency-Key, list), `/payments/{id}`,
  `/payments/{id}/allocations`, `/payments/{id}/reverse`. Lock order: client → payment
  → invoices (sorted). Invoices now report `paid`, `balance`, `collection` and
  `overdue`.

**Tests (Full `pnpm ci:local` (2026-12-03): ALL CI CHECKS PASSED: 330 unit, 195 integration (99 database, 86 API, 10 worker), 85 browser passed / 3 skipped, production checks, gitleaks and audit clean.):** the spec fixture; over-allocation and overpayment refused (excess stays
unapplied); wrong client, unknown invoice, future date, missing reference and too many
decimals refused; **3 concurrent ₹6,000 payments onto a ₹10,000 invoice → exactly one
succeeds**; idempotent replay; duplicate warning; permissions; ledger immutable even for
the owner.

**Decisions for finance:**

1. Same-currency allocation only (cross-currency settlement needs an approved policy).
2. Full reversals only (partial reversal pending approval).
3. Methods that require a reference (bank, UPI, cheque, card, wire).
4. Payments can't be future-dated.
