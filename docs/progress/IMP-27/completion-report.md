# IMP-27: Credit note screens, receipts, reconciliation, bank fees and FX

**Status: Implemented, verified locally (automated); manual test and PDFs pending.**
_Not Done._ Not committed (branch `feature/imp-21-payments`).

**Acceptance (IMP-007):** "Receipt matches ledger; mismatch flagged; fees do not reduce
principal; no unapproved FX or refunds. SR-12/15; AT-14/15." **Met locally** for the
API and screens. Receipt and credit-note **PDFs are not built**.

## Built

| Part                                           | Detail                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Credit note screens (S-12, release scope `v1`) | List; **New credit note** from an issued invoice (per line: quantity or taxable value, showing what can still be credited); detail with lines, taxes, totals, applied/unapplied, maker-checker **Approve** (disabled for the preparer), **Issue** with confirmation, and a warning when credit stays unapplied. "Create credit note" appears on issued invoices for Finance/Admin. |
| Receipts API                                   | `POST /payments/:id/receipt` (idempotent; one per payment; RECEIPT number sequence of a chosen registration; frozen allocations and unapplied amount), `GET /payments/:id/receipt` (status VALID or REVERSED, derived; the original is kept).                                                                                                                                      |
| Settlements API                                | `GET/POST /payments/:id/settlements`: appended versions with an expected-version check; net = gross − fee computed by the server; "reconciled" only if the bank gross equals the payment; otherwise a discrepancy with a reason; another currency only with an approved SETTLEMENT rate; reversing a payment appends an INVALIDATED version.                                       |
| Payment screen (scope `v1`)                    | Receipt card (issue, number, status, allocations) and bank settlement card (result, bank date, amount, fee, live net, note, version history).                                                                                                                                                                                                                                      |

P1 screens follow the release configuration (UXD §10). To try them locally:

```sh
VITE_RELEASE_SCOPE=v1 pnpm dev
```

## Evidence (2026-12-03, `pnpm ci:local`, all passed)

- Unit 351 (web 174, including 4 new credit-screen tests); integration 211 (API 102,
  including 2 new receipt/settlement tests); browser 93 passed, 3 skipped; production
  checks 2/2; secret scan and audit clean.
- AT-15 tests:
  - the receipt shows 1,500 received, 1,000 applied and 500 unapplied, with number
    `RCT/0001`;
  - a replay returns the same receipt and a second receipt is refused;
  - after reversal it shows REVERSED with the same number;
  - a mismatched "reconciled" is refused, a discrepancy needs a reason, and a fee of
    12.50 gives net 987.50 while the invoice still shows 1,000 paid;
  - a stale version gets a 409, reversal appends INVALIDATED, and the database refuses
    a mismatched reconciled row inserted directly.

## Not built / pending

- **PDFs** for credit notes and receipts (the snapshots are stored; templates and worker
  jobs still to do).
- **Editing a draft credit note in the UI** (the API supports it: `PATCH /credit-notes/:id`).
- Manual walkthrough with the v1 scope.
- Finance policy D02: refunds, using unapplied credit on other invoices, cross-currency
  settlement rules, partial reversals.
