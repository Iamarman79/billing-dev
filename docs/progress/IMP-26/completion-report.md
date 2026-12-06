# IMP-26: M03b credits, receipts and settlements schema; TX-03

**Status: Implemented, verified locally, awaiting review (migration and grants review
mandatory; finance policy D02 pending).** _Not Done._ Not committed (branch
`feature/imp-21-payments`).

**Acceptance (IMP-007):** "Credit cap and paid-invoice excess tested; original immutable;
conditional IRP gate. SR-12; AT-14." **Met locally**: see the evidence below.

## Built

| Part                                    | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration `20261210090000_m03b_credits` | `credit_notes` (state-guarded; maker-checker as a CHECK; issued = immutable), `credit_note_items`/`credit_note_taxes` (draft-only; must reference the original's own lines and tax components), `credit_applications` (append-only; original invoice only), `credit_note_balances` view, `receipts` and `settlements` (insert-only), and new owner columns `credit_note_id`/`receipt_id` on `document_numbers`. `invoice_balances` now subtracts credits (new `credited` column, appended). |
| Commit-time checks                      | No line or tax component credited beyond its original value across all issued credits; credit totals equal their lines; no credit over-applied; no invoice below zero from payments and credits combined; an invoice with a credit note cannot be cancelled.                                                                                                                                                                                                                                |
| Settlements guard                       | Consecutive versions; gross − fee = net; RECONCILED only when gross equals the principal (otherwise DISCREPANCY with a reason); another currency only with an approved SETTLEMENT rate; reversed payments can only be invalidated. Fees never touch allocations.                                                                                                                                                                                                                            |
| Engine                                  | `prorate` (exact `a × b ÷ c`, half-up) and `creditLine`/`remainingOf` in `@billing/billing-engine`: credit by quantity or value, tax pro rata per original component, and the last credit on a line takes exactly what remains (no rounding residue).                                                                                                                                                                                                                                       |
| API (TX-03)                             | `GET/POST /credit-notes`, `GET/PATCH /credit-notes/:id`, `POST /credit-notes/:id/approve`, `POST /credit-notes/:id/issue` (idempotent), `GET /invoices/:id/creditable`. Lock order: client → invoice → credit note → sequence. On issue: CREDIT_NOTE number, frozen snapshot (parties copied from the invoice snapshot), apply min(credit, outstanding), remainder stays unapplied.                                                                                                         |
| Cancel guard (also fixes an older gap)  | Cancelling an invoice is refused when a credit note exists **or when payments are applied**. Before this, an invoice with payments could be cancelled, which would have left the money allocated to a void invoice.                                                                                                                                                                                                                                                                         |
| Dashboard                               | "Billed" is now net of credit notes issued in the year (BSD-006).                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Backup rehearsal                        | Now compares the copy's migration history with the original (not with the code), so a database that is merely behind is reported instead of failed. Credit tables added to the row-count check.                                                                                                                                                                                                                                                                                             |

## Conservative defaults pending finance (D02)

- A credit applies only to its original invoice; unused credit stays visible as
  "unapplied". No refunds or transfers to other invoices.
- Credit notes cannot be cancelled.
- E-invoicing registrations cannot issue credit notes (IRP credit registration not built).
- Rounding is half-up per tax component, the same as invoices (D01).
- Permissions: drafting `credit.manage` (Finance/Admin); approval `invoice.approve` by
  a different person; issue `invoice.issue`; reading `invoice.read`.

## Evidence (2026-12-03, this machine)

- Engine unit tests 22/22 (6 new for credits).
- Database integration 99/99, including grants vs manifest with the new tables.
- API integration **100/100**, including the new `credits.test.ts` (8 tests):
  - the AT-14 fixture: 1 of 4 units → 2,500 + 225 + 225, number `CN/…/0001`, invoice
    balance 8,850, original snapshot hash unchanged;
  - caps refused by quantity and by value, and the last unit closes the line exactly;
  - two approved credits racing for the same line: exactly one issued;
  - paid invoice: credit fully unapplied; partly paid: applies 1,800 and leaves 1,150;
  - maker-checker, roles, and editing sending an approved credit back to draft;
  - IRP gate;
  - cancellation guards;
  - database rules enforced past the API (immutability, other-invoice application,
    over-application, self-approval) and the audit trail.
- The security sweep picks up the new routes automatically (viewer writes → 403).
- Local database: `pnpm db:up` applied the migration after a backup.
  `pnpm db:backup:check` passed (12 tables).

## Found and fixed while building

| Found                                                                                                             | Fix                                  |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Audit action names must start with a plain lowercase word (`credit_note.drafted` failed the CHECK and gave a 500) | Actions renamed `credit.*`           |
| In PL/pgSQL an `IF … THEN` condition containing `CASE … THEN` is cut short at the first THEN                      | Parenthesised                        |
| Invoices with payments could be cancelled (pre-existing)                                                          | Refused with a clear message         |
| The restore rehearsal failed when the original was merely behind the code                                         | Compares with the original's history |

## Not built here

- Credit note and receipt PDFs (template work, IMP-27).
- Receipt and settlement API and screens (IMP-27).
- Credit note screens (IMP-27).
