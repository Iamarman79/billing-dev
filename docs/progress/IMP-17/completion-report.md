# IMP-17: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed.

| Acceptance clause                       | Verdict                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Concurrent issue returns one record     | Met (8 parallel requests).                                                                                   |
| Stale approval fails                    | Met (old revision 409; changed content refused; retired rule refused).                                       |
| No number reuse                         | Met (void kept; concurrent issue gives consecutive unique numbers).                                          |
| Cancellation only within approved rules | Met technically: **the rule itself (24 hours, non-IRP only) is a placeholder pending finance decision D02.** |

## Decisions for finance and review

1. Cancellation window (24 hours) and whether cancelled invoices should instead always
   use a credit note (D02).
2. Back-dated invoice dates are allowed today (policy TBD in SRS-005 §05).
3. Who may reopen an approved invoice: currently Finance/Admin (`invoice.approve`).
4. Issuing doesn't ask for a fresh sign-in; say if it should.
