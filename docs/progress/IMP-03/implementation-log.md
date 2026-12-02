# IMP-03: Implementation log

All work was done on 2026-12-02. Nothing is committed.

## What was built

- Added `@billing/validation` with Zod 4.6.7 (past the 3-day release-age gate). The
  package is platform-neutral (no Node types in its build), so the web app can use the
  same schemas later.
- Added these API modules under `apps/api/src/http/`:
  - `api-error.ts`
  - `validate.ts`
  - `auth.ts`
  - `respond.ts`
  - `cursor.ts`
  - `middleware.ts`
- Rewrote `apps/api/src/app.ts` to add the `/api/v1` router, the `routes` hook for
  future modules, the public `/api/v1/openapi.json`, and one error handler.
- Added config `API_CORS_ORIGINS` (exact origins, HTTPS-only in production) and
  `API_CURSOR_SECRET` (at least 32 characters, required in production, random per
  process in development).
- Added the `pnpm contracts:generate` command, which writes
  `docs/contracts/openapi.v1.json` (excluded from Prettier so it is byte-stable).

## Issues found and fixed

| #   | Issue                                                                                                                                     | Fix                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | `z.toJSONSchema` cannot represent transforms (the `ListQuery.limit` string→int) in output mode.                                           | Generate from the **input** side, which is what clients send.                    |
| 2   | The drift test failed: the generator imported only `openapi.ts`, so `HealthPayload` was never registered and dropped out of the document. | `openapi.ts` imports every schema module it documents.                           |
| 3   | The drift test failed again because schema order depended on module load order.                                                           | Components are sorted by name, and Zod's `$id` is stripped.                      |
| 4   | A pre-existing API test expected 404 for `/api/v1/invoices`.                                                                              | Updated to the new policy (401 before routing). The non-API 404 is still tested. |
| 5   | A lint error (redundant `String()`).                                                                                                      | Fixed.                                                                           |
