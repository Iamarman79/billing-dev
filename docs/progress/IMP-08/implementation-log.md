# IMP-08: Implementation log

2026-12-02, branch `feature/imp-06-07-identity`. Committed in `ca395c9`.

- **Migration** `20261203120000_m01b_company_directory`. Applied to the local dev
  database with `pnpm db:up` (forward-only; no reset).
  - Overlapping approved GST periods are blocked by a trigger with an advisory lock,
    because the migrator may not create the `btree_gist` extension.
- **Validation** (`packages/validation`):
  - `tax-ids.ts`: GSTIN state codes, check character and plain-language messages.
  - `settings.ts`: company, registration, bank account, currency, sequence and readiness
    contracts; `formatDocumentNumber` and `documentNumberProblem` (GST 16-character rule).
- **API:**
  - `lib/field-cipher.ts` (AES-256-GCM, key id, masking) and `lib/db.ts` (transactions,
    audit, revision checks);
  - `settings/{repository,routes}.ts`;
  - `config.ts`: `DATA_ENCRYPTION_KEY` (required in production, 32 bytes);
  - `database/src/cli.ts` generates the key into `.local/db.env`.
- **OpenAPI:** all settings paths added; `docs/contracts/openapi.v1.json` regenerated.
- **Found and fixed during testing:**
  - Retiring a registration failed with HTTP 500. The SQL passed an unused parameter;
    PostgreSQL rejects that. Found by the API integration test.
  - Readiness used the UTC date. Between midnight and 05:30 in India it used
    yesterday, and on 1 April the wrong financial year. It now uses the company
    timezone (Asia/Kolkata by default).
