# IMP-18: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed.

| Acceptance clause                  | Verdict                                                  |
| ---------------------------------- | -------------------------------------------------------- |
| Crash replay one logical effect    | Met (tested).                                            |
| IRP timeout reconciles same number | Met against the **mock** IRP.                            |
| No delivery while pending          | Met (no PDF until registered; the PDF job also refuses). |

## Open items

1. **Real IRP integration** (GSP/IRP credentials, payload signing, schema mapping) is
   not built; this needs a provider decision and sandbox credentials.
2. Statutory cancellation of e-invoices (IRP cancel within 24 hours) is not built.
3. A screen for job review: the API exists, the screen doesn't.
