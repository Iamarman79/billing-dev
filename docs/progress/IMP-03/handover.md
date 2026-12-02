# IMP-03: Handover

## Adding an endpoint (IMP-06 onward)

1. Define the DTOs in `packages/validation/src/<module>.ts` with Zod:
   - use `z.strictObject` (unknown fields rejected) and `decimalString` for money;
   - register named DTOs with `.register(contracts, { id })`;
   - import the module from `openapi.ts`.
2. Add the path to `buildOpenApiDocument()`, using `standardErrors('400','401','403',…)`.
   Then run `pnpm contracts:generate` and commit `docs/contracts/openapi.v1.json`.
3. Register the routes through `createApp({ routes(router, ctx) { … } })`:
   - guard with `requirePermission('…')`;
   - parse input with `parseRequest(schema, 'body'|'query'|'params'|'headers', …)`;
   - respond with `sendContract(res, ctx.logger, dataEnvelope(Dto), …)`;
   - report failures only with `ApiError` codes.
4. For lists, use `ListQuery`, a stable `(date, id)` order, and
   `encodeCursor`/`decodeCursor` with the same filter object.

## Configuration

| Variable            | Purpose                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `API_CORS_ORIGINS`  | Comma-separated exact origins. In production, the Vercel web origin(s), HTTPS only.                                    |
| `API_CURSOR_SECRET` | At least 32 random characters. Required in production. Rotating it invalidates outstanding cursors, which is harmless. |

## For the web (IMP-04 onward)

Import `ErrorEnvelope` and `ERROR_CATALOG` from `@billing/validation` to parse API
errors. Map `fields[].path` (`body.items.0.quantity`) to form fields.
