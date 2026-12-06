# IMP-12: Completion report

**Status: Implemented, verified locally, awaiting review and finance approval of the
fixtures.** _Not Done._ Not committed.

| Acceptance clause               | Verdict                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Fixtures including ties and JPY | Met technically. The expected values come from SRS-005 §07 and are **proposed**: finance must approve them independently (IMP-007 §08). |
| No binary-float totals          | Met: BigInt fixed-point only; tested.                                                                                                   |
| Deterministic output            | Met: order-independent, versioned, 500-invoice invariant test.                                                                          |
| SR-05.2/4; AT-05/08             | Contributing.                                                                                                                           |

## Decisions for finance (D01)

1. Half-up rounding **per tax component** (SRS "proposed, not a statutory conclusion").
2. Rounding gross and line discount separately before allocation.
3. Document discount allocated in proportion, largest remainder, line-id tie-break.
4. No invoice-level rounding adjustment (e.g. to the nearest rupee) yet.
