# IMP-03: Completion report

**Status: Implemented, verified locally, awaiting review.** _Not Done._ It still needs
code review, CI evidence and QA.

## Acceptance

> "Contract tests for 400/401/403/409/422; no secrets in errors. TR-11; AT-18/22/27."

| Clause                                 | Verdict (local)                                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Contract tests for 400/401/403/409/422 | **Met.** Also covers 404, 500 and 503.                                                                                                                                               |
| No secrets in errors                   | **Met.** Leak-marker assertions run on every error, and on logs for 500s.                                                                                                            |
| TR-11 conventions                      | **Met for the skeleton.** Covers `/api/v1`, decimal strings, UUIDs, ISO dates, cursor pagination (25/100), unknown fields rejected, and the 400/401/403/404/409/422/429/503 mapping. |
| AT-18/22/27                            | Contributing evidence (local).                                                                                                                                                       |

## Deviations and decisions for review

1. `fields`, not TRD's `fieldErrors`. The SRS and BSD both say `fields`.
2. The 401-before-404 policy.
3. Headers and params invalid → 400; body and query invalid → 422.
4. Rate limiting is not implemented: the code, response and OpenAPI entry exist, but
   there is no limiter.

## Pending

- Engineering-lead review.
- The lead's decision on the `fields` / `fieldErrors` naming.
- IMP-06 must supply the `authenticator`.
