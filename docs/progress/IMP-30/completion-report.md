# IMP-30: Ledger, credit and receipt regression; finance adjustment sign-off

**Status: Partially implemented: engineering regression passed; finance sign-off
pending.** _Not Done._

**Acceptance (IMP-007):** "AT-12–15/17 passed for approved policies; unresolved
mandatory adjustments block launch."

## Engineering regression (2026-12-03, `pnpm ci:local`, all passed)

| AT  | Evidence (automated, local PostgreSQL)                                                                                              | Result |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 12  | `payments.test.ts`: caps, wrong client/currency, concurrent allocations                                                             | Pass   |
| 13  | `payments.test.ts`: full reversal, replay, second reversal refused                                                                  | Pass   |
| 14  | `credits.test.ts`: line and tax caps, racing credits, paid-invoice excess unapplied, original snapshot unchanged, IRP gate          | Pass   |
| 15  | `payments.test.ts`: receipt matches the ledger and is kept on reversal; fee separate from principal; mismatch must be a discrepancy | Pass   |
| 17  | `quotes.test.ts`: exact-revision acceptance, single conversion, stale/expired blocked                                               | Pass   |

Source-link constraints are covered by database tests:

- a credit applies only to its own invoice;
- one invoice per quote (unique source version, CONVERTED final);
- one receipt per payment;
- official numbers are never reused, across invoices, credit notes, quotes and receipts.

Historical snapshots: the invoice snapshot of a credited invoice is byte-identical before
and after (hash compared in `credits.test.ts`).

## Finance sign-off needed (blocks launch for these features)

| Policy (D02)                                      | Current conservative behaviour                                                     |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Credit notes: cancellation                        | Not allowed                                                                        |
| Unapplied credit: refund or use on other invoices | Kept as unapplied; no refund or transfer                                           |
| Credit notes on e-invoicing registrations         | Refused until IRP credit registration exists                                       |
| Partial payment reversal                          | Not allowed (full reversal only)                                                   |
| Cross-currency settlement                         | Only with an approved SETTLEMENT rate; reconciled only when gross equals principal |
| Rounding of credit tax                            | Half-up per component (as invoices, D01)                                           |
| Credit and receipt PDFs                           | Not built: needed before credit notes or receipts are sent to clients              |

**Decision record:** to be filled in by finance:

- approved policies;
- for each AT, pass or N/A (N/A needs finance approval);
- reviewer and date.
