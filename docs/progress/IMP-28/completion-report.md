# IMP-28: M04b quotations, acceptance evidence, TX-04 conversion

**Status: Implemented, verified locally, awaiting review (migration/grants review
mandatory).** _Not Done._ Not committed.

**Acceptance (IMP-007):** "Accepted valid revision converts once; stale/expired blocked;
revalidate tax at issue. SR-11; AT-17." **Met locally.**

## Built

| Part                                       | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Migration `20261211090000_m04b_quotations` | `quotations` (state guard: DRAFT → SHARED → ACCEPTED → CONVERTED, DECLINED; a new revision returns to DRAFT and clears the acceptance; CONVERTED is final; never deleted), `quotation_versions` (unique per revision; valid-until ≥ quote date; immutable once shared), `quotation_items` (immutable once shared), `invoices.source_quote_version_id` (unique; set once while draft), and a `quotation_id` owner on `document_numbers` (QUOTATION sequence). |
| API                                        | `GET/POST /quotations`, `GET/PATCH /quotations/:id` (editing a shared quote creates revision n+1), `POST …/share` (freezes the version, numbers the quote on first share, stores the assumed totals and a hashed snapshot), `…/accept` (exact current revision, date, evidence reference), `…/decline`, `…/convert` (idempotent; a retry with any key returns the same draft; concurrent conversions yield one invoice).                                     |
| Calculation                                | Quote totals come from the invoice calculation (`preview`), so the figures match what the invoice will show. The converted draft goes through the normal draft code, and tax is validated again at submit and issue.                                                                                                                                                                                                                                         |
| Expiry                                     | Shared or accepted quotes past their valid-until date are reported as EXPIRED and cannot be shared, accepted or converted. No timer job is needed.                                                                                                                                                                                                                                                                                                           |
| Permissions                                | `quotation.manage` (Staff, Finance, Admin); conversion also needs `invoice.create`. Viewers: none.                                                                                                                                                                                                                                                                                                                                                           |

## Evidence

- `quotes.test.ts` 5/5:
  - share, number, exact acceptance, one conversion and a retry returning the same
    draft (with 11,800 totals on the draft);
  - a new revision voids the acceptance and the old revision is refused;
  - expired and declined quotes blocked;
  - concurrent conversion gives one invoice;
  - database guards: shared versions and items immutable, conversion final, never
    deleted.
- Full `pnpm ci:local`: all passed (API integration 107, database 99, web 189).
- Local database migrated after a passing backup rehearsal.

## Not built

- Quotation PDF and sending by email (email adapter: IMP-33; until then, share it
  manually).
- Uploading acceptance evidence files (the reference text is recorded; `evidenceId` is
  supported by the API).
