# IMP-04: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ It still needs
code review, CI, QA (including manual screen-reader checks) and design sign-off on the
tokens.

## Acceptance

> "S-01–17 route placeholders gated; keyboard navigation at 320px; no fake live totals. UX-01–04/11–14; AT-26."

| Clause                           | Verdict (local)                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| S-01–17 route placeholders gated | **Met.** All 23 routes for the 17 screen IDs. Session and role guards are tested across the 4 roles (88 cases); P1 is hidden in MVP. |
| Keyboard navigation at 320px     | **Met.** Real-browser keyboard journey: skip link, focus-trapped drawer, focus restore, navigation by keyboard, 24px targets.        |
| No fake live totals              | **Met.** Dashboard tiles say "Not available"; tests assert no digits or currency symbols on any placeholder.                         |
| UX-01–04                         | Tokens, typography, spacing and component primitives in place. Inter is pending its licence.                                         |
| UX-11/12                         | Breakpoints (drawer below 1024px), 320px reflow, focus outline, skip link, landmarks, reduced motion; axe is clean.                  |
| UX-13/14                         | Empty, loading, denied and not-found states; implementation contract (TanStack Query, Zustand); Playwright and axe evidence.         |
| AT-26                            | Contributing evidence. Manual screen-reader checks and usability pilot are outstanding.                                              |

## Pending

- **Product:** decision D03 on role visibility. The current mapping is provisional.
- **Design:** token and visual sign-off, and the Inter font licence.
- **QA:** manual screen-reader pass.
