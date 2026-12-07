# IMP-34: M05b reports, aging, CSV/XLSX exports

**Status: Implemented, verified locally; finance approval of definitions pending.** _Not Done._ Not committed.

**Requirements:** SRS-005 SR-16.1–2 and the §13 metric definitions; BSD-006 §25 "As-of reporting model"; AT-20/22/24.

**Acceptance (IMP-007):** "Export and report same scoped dataset/cutoff; formula injection escaped; FX reconciled."

| Acceptance part                       | Result                                                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Same scoped dataset and cutoff        | **Met.** The export is built from the same query and parameters as the report; the test compares them cell by cell.     |
| Formula injection escaped             | **Met.** CSV and XLSX, unit-tested and in the integration test with a client named `=HYPERLINK(...)`.                   |
| FX reconciled                         | **Met for frozen rates.** Reporting equivalents use the rate frozen on each document; untested with non-INR data (gap). |
| AT-20 as-of balances reconcile        | **Met** in the integration test (aging total = ledger balance view).                                                    |
| AT-20 export contains no unauthorised | **Met.** Role scoping is enforced and tested.                                                                           |

## Built (API only; the S-14 screens are IMP-35)

### Six reports

All at `GET /api/v1/reports/{type}`. Every report accepts `asOf` or `from`/`to`, `clientId` and `currency` filters. Defaults: today in the company time zone, and the financial year to date.

| Report              | What it shows                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aging`             | Each invoice with a positive balance at the cutoff: paid, credited, outstanding, days overdue, and buckets (not due, 1–30, 31–60, 61–90, over 90).                                                              |
| `billing-summary`   | Per client and currency: gross billed, credit notes, net billed, pre-tax sales, tax, cash received, reversals, net cash, unapplied at period end, and cohort collection rate (N/A when nothing was billed).     |
| `tax-summary`       | Tax components (code, rate) on invoices, less those on credit notes (negative).                                                                                                                                 |
| `client-statement`  | One client: opening balance, then invoices, cancellations, credit notes, payments and reversals, each by its own date, with a running balance per currency.                                                     |
| `service-analysis`  | Billed and credited amounts by catalogue service and SAC/HSN.                                                                                                                                                   |
| `currency-analysis` | Per currency: original amounts, and reporting equivalents from **frozen** rates only (credits use their invoice's rate; reversals their payment's). Documents without a frozen rate are counted, not converted. |

### How figures are computed

- **One cutoff, one snapshot.** Rows, per-currency totals and the row count are read in a single repeatable-read, read-only transaction.
- **Balances come from dated entries,** never from stored totals: allocations, deallocations, credit applications, reversals and cancellation dates, each by its effective date. So a past cutoff shows the past.
- **Which invoices count:** an invoice counts once it is issued. It drops out from its cancellation date. Invoices awaiting statutory registration are excluded.
- **Currencies are never mixed.** Totals are one row per currency. Only the currency analysis adds reporting equivalents, and only from frozen rates.
- **Large results:** the screen gets at most 500 rows, while totals always cover every row (`rowCount` and `truncated` are returned).
- Each report carries its definitions as `notes`, including "proposed, awaiting finance approval" where that applies.

### Exports

- `POST /api/v1/reports/{type}/export` with `{ format: "csv" | "xlsx", ...filters }`.
- **Format:** the same table as the report, with a "Row" column (DETAIL/TOTAL). XLSX adds an "About" sheet with the cutoff, filters, row count and definitions.
- **Formula escaping (OWASP):** any text that starts with `= + - @`, a tab or a carriage return gets a leading apostrophe. Numbers are written as numbers only in numeric columns, and only when they are plain decimals.
- **Size limit:** up to 50,000 rows. Beyond that the request is refused with a message to narrow the filters.
- Every export is audited (`report.exported`) with the report, filters, row count and the file's SHA-256, which is also sent as `X-Content-SHA256`. Responses use `Cache-Control: no-store`.
- **No new dependency.** The XLSX is a minimal SpreadsheetML package zipped with Node's `zlib`.

### Access

| Role           | Can read                          | Can export |
| -------------- | --------------------------------- | ---------- |
| Finance, Admin | All six reports                   | All six    |
| Viewer         | Aging, tax summary, service sales | Nothing    |
| Staff          | Nothing                           | Nothing    |

- Reading uses the existing `report.read` permission. Reports that show cash or payments (billing summary, client statement, currency analysis) also need `payment.read`, so a viewer cannot reach payment data through a report.
- Exporting uses `report.export`.
- No new permissions or grants were needed.

### No migration

The existing indexes cover these queries: allocations and credit applications by (invoice, effective date), invoices by client, currency, state and due date, and reversals by date. Report views/functions in the database were not needed because the definitions live in one module. Query plans on staging volumes belong to IMP-36.

## Files

- `packages/validation/src/reports.ts`: contracts (`ReportQuery`, `ReportExportInput`, `Report`), registered in OpenAPI; `docs/contracts/openapi.v1.json` regenerated.
- `apps/api/src/reports/reports.ts`: definitions, runner, routes.
- `apps/api/src/reports/export-files.ts`: CSV, XLSX and ZIP writers.
- `apps/api/src/routes.ts`: routes registered.
- Tests:
  - `apps/api/test/integration/reports.test.ts` (5);
  - `apps/api/test/export-files.test.ts` (4).

## Evidence

- **Integration (real PostgreSQL, synthetic data), 5/5.** The ledger: three invoices of 11,800, a 5,000 part payment, a 500 unapplied payment, a 1,000 payment then reversed, and a 2,950 credit note.
  - **Aging:** 27,450 outstanding, equal to the live ledger balance view.
    - A cutoff before issue gives no rows.
    - Bucket edges: due on the cutoff is "not due"; +1 day, +45 and +91 days land in the right buckets.
    - Client and currency filters narrow rows and totals together.
  - **Billed and collected:**
    - gross 35,400; credits 2,950; net 32,450;
    - pre-tax 27,500; tax 4,950;
    - cash 6,500, less reversals 1,000, gives net 5,500;
    - unapplied 500;
    - collection rate 15.41% (5,000 / 32,450).
    - Client rows add up to the totals.
  - **Tax summary:** CGST/SGST of 2,700 each on invoices, less 225 each on the credit. Net 4,950, matching the billed-and-collected tax.
  - **Service and currency reports:** match the same totals.
  - **Client statement:**
    - closing 15,150 (owed 15,650 less 500 unapplied);
    - seen from the next day, today's entries become the opening balance;
    - a missing client gives 422; an unknown client gives 404.
  - **Exports:**
    - the CSV equals the report row by row, totals included;
    - the formula-looking client name is escaped;
    - the XLSX has numeric cells, escaped text, no formulas and the About sheet;
    - two audit rows, whose SHA-256 matches the header;
    - a bad format or reversed dates give 422.
  - **Access:**
    - viewer: 200 on aging and tax, 403 on billing summary, statement and export;
    - staff: 403;
    - no token: 401;
    - an unknown report or unknown filter is rejected;
    - refused exports leave no audit row.
- **Unit, 4/4:** formula escaping, CSV quoting/BOM/numeric columns, XLSX structure and escaping, and ZIP directory.
- **Independent check:** a generated workbook opens in `openpyxl` 3.1.5 with warnings treated as errors. Numbers are read as numbers; the escaped text is read as text. `unzip -t` reports no errors.
- **Full `pnpm ci:local`:** see the final section.

## Deviations

- **Exports are synchronous downloads, not background jobs.** The spec says "export jobs". A bounded (50,000-row) export from one snapshot completes within the request, and storing export files would need private object storage and retention rules that do not exist yet. Moving exports to the worker can come later without changing the definitions. This needs approval.
- **No database report views.** BSD-006 names `v_receivables_aging` and others. As-of reports need a cutoff parameter, so the definitions live as parameterised SQL in one API module instead.

## Not done / needs a decision

- **Finance approval:**
  - the aging buckets;
  - the cohort collection-rate definition;
  - the client statement treating unapplied payments as reducing the balance;
  - tax-summary scope (zero-rated invoices without tax components are not listed);
  - using the invoice's frozen rate for credit notes in the currency analysis.
- **Not tested with non-INR data.** The integration fixture is INR only. Mixed INR/USD (SRS §20 "mix INR/USD and credits/reversals") needs approved exchange-rate fixtures, and it remains a gap.
- No screens yet; they are IMP-35 (S-14).
- No query plans on staging-sized data (IMP-36).
- Not opened in Microsoft Excel or Google Sheets. Only `openpyxl` and `unzip` checked the file.

## Full local CI

`pnpm ci:local`: **ALL CI CHECKS PASSED** (2026-12-07).

| Suite       | Results                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| Unit        | web 206, api 63, billing-engine 29, validation 37, tax-engine 20, worker 12, database 16, templates 8 |
| Integration | database 99, worker 10, api 119                                                                       |
| E2E         | 93 passed; production checks 2/2                                                                      |
| Other       | lint, typecheck, contracts, secret scan and dependency audit clean                                    |
