# IMP-08: Completion report

**Status: Partially implemented. Verified locally, awaiting review.** _Not Done._ Committed in `ca395c9`. Templates are not built (see below).

| Acceptance clause                           | Verdict                                                                                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version company details                     | Met. Draft → publish; published versions immutable (trigger); issued documents will reference a version.                                                        |
| Registrations, banks, currencies, sequences | Met.                                                                                                                                                            |
| **Templates**                               | **Not met.** Document/PDF template choice and a logo are not built. They belong with document generation; I recommend moving them to IMP-18/19 (your decision). |
| Approved versions only                      | Met. Only published company versions and approved registrations count.                                                                                          |
| Audit changes                               | Met. Every change audited; tax IDs masked; account numbers never logged.                                                                                        |
| Pending legal config blocks issue           | Met for the check (`/settings/readiness` lists the blockers). Issuing doesn't exist yet: IMP-17 must refuse while blockers remain.                              |
| AT-02/21                                    | Contributing; AT-02 final regression is later per the spec.                                                                                                     |

## Decisions for review

1. **Encryption key:** one local key in `.local/db.env`. Staging and production need a
   key in the secret store, plus a rotation plan (the stored key id supports
   re-encryption). Losing the key makes stored account numbers unreadable.
2. **Numbering defaults:** `INV/26-27/0001` style. Finance should confirm the format
   (D02), including whether numbers restart each financial year.
3. **Readiness** asks only for a published company, an approved registration valid today
   and an invoice sequence for the current year. Finance may want more (e.g. a bank
   account).
4. **Mandatory reviews:** the migration and its grants (no DELETE; column grants for
   support).
