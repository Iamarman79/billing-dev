# IMP-09: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ Committed in `ca395c9`.

| Acceptance clause                    | Verdict                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scopes enforced                      | Met. `client.read/manage`, `service.read/manage` checked by the API on every route; tested per role. Record-level visibility is "everyone sees all" per D03. |
| Archived excluded from new selection | Met. Lists hide them by default; `selectableClient()` refuses them; the pickers ask for active records only.                                                 |
| No destructive delete                | Met. No delete route; no DELETE grant; archive and restore only.                                                                                             |
| SR-03; AT-03/22                      | Contributing (AT-03 completes with invoice drafts).                                                                                                          |

## Decisions for review

1. **Duplicates warn, not block** (same normalized name). The person sees links to the
   existing clients and can archive the new one.
2. **Client edits are full replacements** with a revision check, which keeps the API
   simple and conflict-safe.
