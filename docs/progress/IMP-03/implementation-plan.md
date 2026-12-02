# IMP-03: Implementation plan

| Field      | Value                                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-03. Sprint 1 (E01), 2 days estimated                                                                             |
| Work       | "Set API v1 contracts: Zod DTOs, error envelope, request IDs, decimal strings, cursor pagination, OpenAPI skeleton." |
| Depends on | IMP-01 (implemented, awaiting review). The user authorized proceeding on 2026-12-02.                                 |
| Acceptance | "Contract tests for 400/401/403/409/422; no secrets in errors. TR-11; AT-18/22/27."                                  |
| Sources    | TRD-002 TR-11; SRS-005 §14–15; BSD-006 §22–24                                                                        |

## Scope

- **In scope:**
  - `packages/validation` (`@billing/validation`): platform-neutral Zod 4 primitives
    (UUID, `YYYY-MM-DD`, UTC timestamp, ISO 4217 code, decimal strings, money).
  - The error catalogue and envelope; data and list envelopes; `ListQuery` (default 25,
    max 100); `RevisionAction`; `Idempotency-Key`.
  - An OpenAPI 3.1 builder driven by a Zod registry, and a committed
    `docs/contracts/openapi.v1.json` with a drift test.
  - API:
    - the `/api/v1` router;
    - fail-closed authentication gate and permission guard;
    - request validation that maps to 400 or 422 with field paths;
    - response-contract validation;
    - signed, filter-bound cursors;
    - a CORS allowlist and security headers;
    - a single error handler.
  - Contract tests.
- **Out of scope:**

  | Item                                            | Owner                            |
  | ----------------------------------------------- | -------------------------------- |
  | Business endpoints and DTOs                     | IMP-06, IMP-09, IMP-14 and later |
  | Real JWT verification                           | IMP-06                           |
  | Idempotency persistence (`idempotency_records`) | IMP-11 (M04a)                    |
  | Rate limiting (code and response defined only)  | Later hardening                  |

## Decisions to review

1. The field-error key is `fields` (SRS §15 and BSD §24). TRD TR-11 says `fieldErrors`;
   this conflict is recorded here rather than silently resolved.
2. An unknown `/api/v1/*` route returns 401 before routing, so unauthenticated callers
   can't map the API. Authenticated callers get 404.
3. Headers and params that make a request unusable return 400 `MALFORMED_REQUEST`;
   body and query field problems return 422 `VALIDATION_FAILED`.
4. Auth verifier outages return 503 `UNAVAILABLE` with `Retry-After`, not 401.
