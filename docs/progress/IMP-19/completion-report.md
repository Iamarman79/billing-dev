# IMP-19: Completion report

**Status: Implemented, verified locally, awaiting review and a human PDF inspection.**
_Not Done._ Not committed.

| Acceptance clause             | Verdict                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| 200 lines visible             | Met for the HTML (all rows; header repeats; rows don't split) and a multi-page PDF. Visual check pending. |
| Issued PDF exact totals       | Met: totals are printed from the snapshot strings (no recalculation).                                     |
| Retries no new invoice        | Met.                                                                                                      |
| Block arbitrary remote assets | Met: CSP, no JavaScript, every request aborted (tested).                                                  |

## Decisions for review

1. **Playwright instead of Puppeteer** (rationale in the log).
2. **Production storage** (private bucket) and Chromium on the host are pending
   (IMP-05 accounts). Production refuses to render without configured storage.
3. **Template branding** (logo, colours, layout) is provisional; the logo is not built
   (it was the IMP-08 "templates" gap).
