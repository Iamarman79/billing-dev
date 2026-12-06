# IMP-25: Staging walkthrough, training draft, P0 gate decision

**Status: Partially implemented: documents drafted; walkthrough and decision blocked.**
_Not Done._ Not committed.

**Acceptance (IMP-007):** "Written P0 gate decision; unmet conditional rules mean
sandbox-only. NFR-07; AT-26/27."

## Delivered

- [G4 gate evidence pack](../../handover/G4-gate-evidence-pack.md):
  - the G4-targeted acceptance tests mapped to their automated evidence, each marked
    local-only;
  - defect and gap triage;
  - pilot baseline measures, all computable from data already stored;
  - an empty decision block for product, finance and QA to sign.
  - Engineering recommendation: **hold**.
- [Training draft](../../guides/P0-training-draft.md): roles, step-by-step tasks and a
  walkthrough checklist that covers payments and keyboard-only use.

## Blocked

| Item                     | Blocked on                                                                      |
| ------------------------ | ------------------------------------------------------------------------------- |
| Staging walkthrough      | No staging environment (IMP-05 provider accounts)                               |
| Written P0 gate decision | Product and finance, who sign the pack; also needs items 1–8 of its triage list |
| Baseline pilot measures  | Need real walkthrough sessions to measure                                       |

No code changes in IMP-25.
