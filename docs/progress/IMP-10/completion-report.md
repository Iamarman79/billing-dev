# IMP-10: Completion report

**Status: Implemented, verified locally (automated), awaiting review and your manual
test.** _Not Done._ Committed in `ca395c9`.

| Acceptance clause                               | Verdict                                                                                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| S-04/05 directory and S-17 settings forms       | Met: clients, client details, services and categories, company, tax and currencies, numbering.                               |
| Contextual pickers                              | Met: `ClientPicker` and `ServicePicker`, ready for IMP-15. They are not on a screen yet: the invoice editor doesn't exist.   |
| Validation/error states                         | Met: inline field errors (local and server), conflict reload, loading, empty, access denied.                                 |
| Create/edit/archive and return to draft context | Met. The draft side is wired in IMP-15.                                                                                      |
| No sensitive values in logs                     | Met: API logs carry no bodies or query strings (tested); account numbers are never returned; the browser stores nothing new. |
| SR-02/03; AT-02/03/26                           | Contributing; AT-26 checks (axe, 320px, keyboard) pass for the new screens.                                                  |

## Decisions for review

1. **Settings are administrator-only** in this release (D03 #6–8). Finance can't see
   settings; readiness is also available to anyone with `invoice.issue`.
2. **Tax screen renamed** from "Tax and FX settings" to "Tax and currencies". FX rate
   sources arrive with IMP-13.
3. **Plain controlled forms** (no form library yet), as in IMP-07.
