# IMP-13: Completion report

**Status: Implemented, verified locally, awaiting review and finance confirmation of
the rules.** _Not Done._ Not committed.

| Acceptance clause                       | Verdict                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| Missing approved rules block issue      | Met: they block submit validation now (IMP-14); IMP-17 reuses the same check at issue.       |
| Invalid combination returns field paths | Met: every issue has the request path.                                                       |
| FX snapshot inputs validated            | Met: presence, purpose, direction and date. Freezing the rates happens at issue (IMP-16/17). |

## Decisions for finance (D01). These are engineering guards, not tax advice

1. A foreign-currency invoice from a GST-registered supplier requires a **statutory**
   INR rate as well as a reporting rate.
2. A rate must be dated **on or before** the invoice date (no maximum age yet).
3. LUT and IGST-paid export lines are not mixed on one invoice.
4. Which union territories use UTGST is decided by the approved rule, not hard-coded.
5. The export eligibility evidence fields still need to be defined (they are free-form
   key/values for now).
