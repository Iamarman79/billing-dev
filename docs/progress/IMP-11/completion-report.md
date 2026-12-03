# IMP-11: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed.
The dev-build browser suite was not re-run (see the testing report).

| Acceptance clause         | Verdict                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| FKs tests                 | Met. Restrict-only foreign keys; deletion refused even for the owner.                                                  |
| Precision tests           | Met. Exact decimals; overflow rejected; no float types anywhere.                                                       |
| Profile version tests     | Met. Lifecycle, immutability, no overlaps, coherent components.                                                        |
| Staged job claim          | Met. SKIP LOCKED claim, lease tokens, fencing, backoff, review.                                                        |
| Owner checks              | Met. Document ownership rules; line/tax changes only on drafts; job and idempotency rows written by their owners only. |
| SR-04/05/X02; AT-04/05/23 | Contributing; calculation and issuing come next.                                                                       |

## Decisions for review

1. **Line deletion on drafts:** the only DELETE grants in the schema, guarded to DRAFT
   invoices. The alternative is soft-removed lines.
2. **Tax treatments list** (`TAXABLE`, `EXEMPT`, `NIL_RATED`, `EXPORT_LUT`, …) and the
   rule that exempt/LUT profiles carry no rate. Finance should confirm (D01).
3. **Seeded TEST profiles** (18% split, IGST 18, zero-rated LUT) exist only in
   disposable/test databases, keyed `TEST-…`; never real rules.
4. **Mandatory reviews:** migration and grants.
