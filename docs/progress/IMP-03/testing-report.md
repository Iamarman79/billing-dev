# IMP-03: Testing report

| Field       | Value                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date        | 2026-12-02                                                                                                                                                                              |
| Environment | macOS arm64, Node 26.14.0, pnpm 12.24.0                                                                                                                                                 |
| Commands    | `pnpm check` (lint, format, typecheck, unit and contract tests) and `pnpm build` both exit 0. The full clean-copy rerun is in the [IMP-05 testing report](../IMP-05/testing-report.md). |

## Results

- **`@billing/validation`: 26/26 pass.**
  - Decimal-string accept and reject tables (rejects numbers, exponents, `+`, separators,
    excess scale and NaN).
  - Strict money objects.
  - Real calendar dates.
  - Pagination limits (25 default, 100 maximum; rejects `1e2`, `-1`, `2.5`).
  - The error catalogue matches SRS §15 statuses.
  - The envelope rejects extra keys (e.g. `stack`) and unknown codes.
  - The OpenAPI document is 3.1, every `$ref` resolves, and every error response uses
    `ErrorEnvelope`.
  - The committed contract file is up to date (drift test).
- **API: 39/39 pass**, of which 25 are new contract tests. Every error response is
  checked against `ErrorEnvelope`, the echoed request ID, `no-store`, and a leak list
  (`postgresql://`, `password`, `stack`, `at`, `SELECT `, `node_modules`).

## Contract tests by status

| Status | Cases                                                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | Invalid JSON (body content, e.g. `hunter2`, not echoed); non-JSON content type; oversized body; missing or invalid `Idempotency-Key`                                   |
| 401    | No token, unknown token, wrong scheme, malformed bearer; existing and unknown routes give identical responses; no authenticator configured means every resource is 401 |
| 403    | Authenticated caller without the permission                                                                                                                            |
| 404    | Unknown route, after authentication                                                                                                                                    |
| 409    | `REVISION_CONFLICT` with `latestRevision`; `IDEMPOTENCY_MISMATCH`                                                                                                      |
| 422    | Field paths for empty, number-as-money and unknown keys (`unrecognized_key`); out-of-range `limit`; tampered cursor                                                    |
| 500    | Thrown error containing a DB URL and password: neither appears in the response **or the logs**; a handler breaking its own response contract returns a generic 500     |
| 503    | `Retry-After` set; auth-verifier outage returns 503, not 401                                                                                                           |

Success paths:

- 201 with a contract-valid envelope; money stays a string.
- Cursor walk over 30 rows: 25 + 5 rows, no duplicates or gaps.
- Cursors are bound to their filters and secret.
- CORS allowlist works and does not use credentials mode.
- Security headers are present; the OpenAPI endpoint is public.

## Not run

- Business endpoints don't exist yet; the probe resource exists only in tests.
- No real JWT verification (IMP-06).
- No OpenAPI validation with a third-party validator; structural checks are in-house.
- No CI (IMP-05).
