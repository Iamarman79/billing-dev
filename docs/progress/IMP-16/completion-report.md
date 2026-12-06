# IMP-16: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed.

| Acceptance clause                  | Verdict                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| Constraints present on actual DB   | Met: tested against the real migrated database (not mocks).                      |
| Frozen rows resist runtime updates | Met: snapshots, numbers, approvals, events and IRP evidence, even for the owner. |
| Reservations unique                | Met.                                                                             |

**Decision for review:** `einvoicing_required` lives on the registration (whether the
turnover-based e-invoicing mandate applies is finance's call, D01/D02). There is no
settings screen for it yet. Migration and grants review is mandatory.
