# IMP-14: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Not committed.

| Acceptance clause                         | Verdict                                                                                        |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Stale edit 409                            | Met.                                                                                           |
| Incomplete draft saves                    | Met.                                                                                           |
| Submit validation rejects                 | Met: `POST /invoices/{id}/validate`; the actual submit transition is IMP-17 and will reuse it. |
| Client defaults copied                    | Met (and service defaults).                                                                    |
| Reorder; authoritative calculate; preview | Met.                                                                                           |
| SR-04; AT-03/04/18                        | Contributing (the editor screen is IMP-15).                                                    |

## Decisions for review

1. Draft creation **requires** an Idempotency-Key, so a double-click or a retry never
   makes two drafts.
2. Saves are **whole-draft replacements** (autosave-friendly); absent fields are cleared.
3. Draft saves are not audited (only creation is); edits become auditable once
   submitted (IMP-17).
4. Defaults only fill **empty** fields, and only when a client or service is newly
   chosen.
