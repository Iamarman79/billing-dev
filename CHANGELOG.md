# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[SemVer](https://semver.org/) once releases begin.

## [Unreleased]

### Added: upload your own invoice template, HTML or SVG (owner decision 2026-12-08)

- Settings → Invoice template → "Your own invoice template": administrators upload an
  `.html` or static `.svg` design with `{{placeholders}}`, preview it with sample data, and
  use it for new invoices (or switch back to the built-in one). Starter HTML and SVG files
  can be downloaded from the same card.
- Templates only change the look: every amount and tax comes from the system and every
  value is escaped. Uploads with scripts, event handlers, forms, frames, outside links,
  images or styles, or unknown placeholders are refused, with every problem listed.
- SVG templates are one page with fixed line slots; issuing an invoice with more lines than
  the active SVG allows is refused before the invoice is issued.
- Issuing freezes the active template (`customTemplateId` in the snapshot); the worker
  renders it in the same offline, script-free browser and records it as a template version.
- Migration `20261216090000_m04e_custom_templates` (insert-only, immutable tables). Needs
  migration and tax-document review. LaTeX is not built yet (needs Tectonic installed).

### Changed: logos are uploaded as static SVG (owner decision 2026-12-07)

- Settings → Invoice template now accepts only a static SVG logo (no PNG/JPEG). The API
  refuses SVGs with scripts, event handlers, animation, embedded HTML, external links or
  entity declarations; the PDF shows the logo only through `<img>`.
- Migration `20261215090000_m04d_svg_logo` widens `logo_mime`; earlier PNG/JPEG branding
  versions still render. Needs migration review.

### Added: exempt and VAT tax rules (owner decision 2026-12-07; awaiting tax review)

- Settings → Tax → "Exempt and VAT tax rules": administrators add Exempt (non-GST),
  Exempt (international, out of scope) and VAT/foreign-tax rules with one rate. Each is
  approved on creation, audited (`settings.tax_rule_created/retired`) and can be retired;
  a retired name can be reused as a new version. GST rules are not editable here.
- The rules appear in the invoice editor's "Tax rule" list. The tax engine keeps them to
  their mode: VAT only on international invoices, never on domestic non-GST ones.
- Invoices print foreign VAT as "VAT @ 20%". API: `GET/POST /settings/tax-rules`,
  `POST /settings/tax-rules/{id}/retire`. No migration.

### Changed: administrator approval controls, M02c (owner decision 2026-12-07; awaiting review)

- Only administrators approve invoices and credit notes (Finance loses `invoice.approve`).
  An administrator's own invoice is approved on submit ("Approve invoice"), and they may
  approve credit notes they prepared (`document.approveown`). Deviates from D03 #4
  maker-checker for administrators; the database no longer refuses self-approved credits.
- Only administrators cancel issued invoices (`invoice.cancel`; same 24-hour window, no
  payments or credits) and delete never-issued ones (`invoice.discard`, new `DISCARDED`
  state: kept with its history, hidden from the list, no number used).
- Migration `20261214090000_m02c_admin_approval_controls`; tests updated to the new rules.

### Changed: invoice template v3 in the company's existing invoice design (awaiting review)

- Card layout matching the company's existing invoice: header band, invoice number and date
  bar, Bill To / From cards, project/reference panel, service table with a bold title and
  description (first line of a line's description is the title), totals, payment-details
  card and footer with phone and email. Currency symbols (₹, $) instead of codes.
- Invoices with no tax (non-GST, export under LUT) hide the tax column and tax rows; GST
  invoices show each component (CGST/SGST/IGST) in the totals.
- `TEMPLATE_VERSION` 2 → 3; already-issued PDFs keep the version they were rendered with.

### Added: IMP-35 reports screen and v1 browser regression (awaiting review)

- Management → Reports (scope v1): six reports with cutoff/period, client and currency
  filters, per-currency totals, drill-down to invoices/clients and CSV/Excel downloads.
- `pnpm test:e2e:v1`: axe and 320px reflow for every P1 screen, keyboard-only reports run,
  and a role matrix over all screen families; added to local and GitHub CI.

### Added: IMP-34 reports and exports (awaiting review)

- Six as-of reports (aging, billed and collected, tax summary, client statement, sales by
  service, currency and FX) at `/api/v1/reports/{type}`, computed from effective-dated
  ledger entries for one cutoff; CSV/XLSX exports that equal the report, escape
  spreadsheet formulas and are audited. No migration.

### Added: IMP-31/32 recurring invoices (awaiting review)

- Recurring schedules prepare one draft invoice per date (never issued automatically),
  with pause/resume, month-end handling, missed runs held for review, retry and skip
  (migration `20261213090000_m04c_recurring`). Screens under Sales → Recurring (scope v1).

### Changed: international invoice checks are configurable

- Settings → Tax and currencies → **International invoices**: administrators can relax,
  one by one, the four export checks (tax rule on every line, export eligibility,
  LUT/declaration for zero-tax exports, statutory exchange rate). Strict remains the
  default; GST invoices are unaffected; every change is audited (migration
  `20261212090000_m01c_invoicing_policy`).

### Added: IMP-28/29 quotations (awaiting review)

- Quotations with revisions frozen on share, numbered from the quotation sequence,
  exact-revision acceptance with evidence, decline, and one-time conversion to a linked
  draft invoice (a retry returns the same draft; expired quotes are refused).
- Quotation screens (release scope v1).
- IMP-30: regression evidence for AT-12–15/17 and the finance sign-off list.

### Added: IMP-27 credit note screens, receipts and bank settlements (awaiting review)

- Credit note list, creation from an issued invoice, approval and issue (release scope v1).
- One numbered receipt per payment, kept and marked reversed after a reversal.
- Bank settlement versions: fees separate from principal, mismatches recorded as
  discrepancies with a reason, invalidated on reversal.

### Added: IMP-26 credit notes (TX-03) and receipts/settlements schema (awaiting review)

- Credit notes against issued invoices: by quantity or value, tax pro rata, capped per
  line and per tax component (also at commit), maker-checker, own number sequence,
  frozen snapshot, applied to the original invoice up to its balance (remainder
  unapplied).
- Receipts and settlements tables with database guards (insert-only).
- Invoice balances and the dashboard account for credits.

### Fixed

- An invoice with payments applied could be cancelled; it is now refused.
- `pnpm db:backup:check` no longer fails when the original database is merely behind the code.

### Added: IMP-25 G4 evidence pack and training draft (documents only)

- Gate evidence pack with acceptance-test register, triage and pilot measures; the
  decision itself awaits product and finance.
- Role-based training draft with a walkthrough checklist.

### Added: IMP-24 P0 smoke and restore rehearsal (partially implemented, awaiting review)

- `pnpm db:backup:check`: backs up the local database, restores it into a throwaway
  copy, checks migrations, row counts and ledger/lifecycle invariants, then drops the copy.
- Security sweep over every mounted API route (anonymous, forged/expired tokens, viewer
  writes, no 500s, safe error bodies).
- End-to-end P0 journey test (draft → issue → payments → reversal → dashboard → audit).
- Browser and accessibility smoke for payments.
- `registerApiRoutes`: one place where API modules are mounted, shared by the server and
  the tests.

### Added: IMP-21 to IMP-23 payments ledger, payments screens, dashboard

- Immutable payments with append-only allocations and full reversals; commit-time
  checks against over-allocation and negative balances; idempotent recording; client-first
  locks.
- Invoices show paid, balance, collection state and overdue.
- Payments screens (record, apply, reverse with reason) and a live dashboard per
  currency.

### Added: dark mode, customizable invoice template, schema-drift detection

- **Dark mode:** light/dark/system switch (header from 640px, navigation menu on
  phones); same semantic tokens with an AA-contrast dark palette; remembered per device;
  axe-clean in both themes.
- **Invoice template in Settings (S-17):** accent colour, logo (PNG/JPEG ≤ 256 KB,
  verified by content; SVG refused), footer text, optional SAC/HSN, tax summary and bank
  sections; live preview in a sandboxed frame. Each save is an immutable branding
  version; issued invoices keep the version they were issued with (template v2).
- **Schema drift:** `pnpm db:up` verifies nothing is pending after migrating; the API and
  worker warn at startup and report readiness down when tables are missing.

### Added: IMP-15 to IMP-20 invoice editor, lifecycle, worker, PDFs and review screens (implemented, awaiting review)

- **IMP-16 migration (M02b):** approvals, append-only events, the official number
  registry (unique, never changed or deleted, void kept), frozen invoice snapshots, IRP
  registration records; invoice transitions enforced and content frozen outside DRAFT.
- **IMP-17 lifecycle (TX-01):** submit, return, approve (maker-checker, exact
  revision), reopen, issue (number + snapshot + PDF/IRP job atomically and
  idempotently), cancel (24-hour placeholder rule, pending D02).
- **IMP-18 worker:** job processor with leases, heartbeat, fencing, retries and review;
  mock IRP adapter with lookup-first reconciliation; `/jobs` review API.
- **IMP-19 PDFs:** `packages/invoice-templates` (escaped A4 template, bundled Noto Sans
  with ₹, versioned), Chromium renderer with every request blocked, write-once private
  storage with checksums, template versions, signed 5-minute downloads, regenerate
  after failure.
- **IMP-15/20 screens:** invoice list, editor (autosave, conflict recovery, server
  totals), review (approve/return), details (lifecycle/IRP/PDF states, issue, reopen,
  download, cancel).
- **Fixed:** wide drop-downs no longer overflow small screens; browser tests can run
  beside `pnpm dev`.

### Added: IMP-12 to IMP-14 calculation engine, tax context and draft API (implemented, awaiting review)

- `packages/billing-engine`: exact BigInt decimal calculation (no floats): discounts,
  proportional document-discount allocation, currency minor units (JPY 0), half-up
  per tax component, overflow checks, versioned output, FX conversion.
- `packages/tax-engine`: GST intra/inter-state split, non-GST classification,
  export/LUT eligibility, reporting and statutory FX checks, effective-date guards and
  reverse charge, each problem with its field path.
- Draft API: `GET/POST /invoices`, `GET/PUT /invoices/{id}`, `POST /invoices/preview`,
  `POST /invoices/{id}/validate`; idempotent creation, revision-checked autosave,
  client and service defaults, server-side totals and tax rows.

### Fixed

- Development test users now see a plain explanation instead of "Authentication is
  required." when a screen needs real data (`e0c3a97`).

### Added: IMP-11 billing data model and job/idempotency primitives (implemented, awaiting review)

- **M02a migration:** versioned tax profiles and components (approved rows immutable,
  no overlapping versions, GST and foreign VAT kept apart), export authorizations
  (LUT/bond, evidence required), immutable exchange-rate observations, invoices, lines
  and tax components (exact decimals, draft-only changes, tax totals reconciled at
  commit, archived clients/services refused), private document metadata, jobs and
  idempotency records.
- **Job queue primitives:** enqueue, SKIP LOCKED claim with lease tokens, fencing,
  backoff, review routing and lease reclaim.
- **Idempotency helper** for financial commands (canonical request hash; replay; 409 on
  a reused key).
- **Synthetic seed:** clearly marked TEST tax profiles and a TEST USD→INR rate.

### Added: IMP-08 to IMP-10 settings and directory (implemented; IMP-08 templates not built)

- **M01b company/directory migration:** versioned company details (published versions
  immutable), GST registrations (no overlapping approved periods; approved rows only
  retire), encrypted bank accounts, currencies, forward-only invoice sequences, clients,
  contacts, addresses, services and categories. No DELETE grants; column grants in the
  manifest.
- **Field encryption:** AES-256-GCM for bank account numbers; `DATA_ENCRYPTION_KEY`
  generated by `pnpm db:up` (required in production).
- **Validation:** GSTIN check character with plain-language messages; GST numbering
  rule (at most 16 characters, letters, digits, `-` and `/`).
- **API:** `/settings/*` (admin-only, recent sign-in, audited), `/settings/readiness`,
  `/currencies`, `/clients`, `/services`, `/service-categories`. OpenAPI updated.
- **Web:** Clients (S-04) and client details, Services (S-05), Company, Tax and
  currencies, and Numbering settings (S-17); client and service pickers.
- **Fixed during testing:** retiring a registration returned 500; readiness used the
  UTC date instead of the company's; the Services page overflowed at 320px.

### Added: IMP-06/07 identity, sign-in, team and audit (implemented, awaiting review)

- **M01b identity migration:**
  - roles, permissions and the role matrix (SRS + D03);
  - users and user roles (one per user), invitations (one pending per email, 72 hours);
  - append-only `audit_logs` (grant + trigger);
  - a last-admin database guard;
  - explicit grants matching the manifest.
- **Supabase Auth adapter:** ES256 JWT verification via the JWKS; provider admin
  (invite, block, MFA reset).
- **API authentication:**
  - per-request active-user and permission loading;
  - `MFA_REQUIRED` (Admin/Finance), `REAUTHENTICATION_REQUIRED` (60 minutes),
    `LAST_ADMIN_PROTECTED` and `INVITATION_UNAVAILABLE` error codes.
- **Endpoints:** `/me`, `/invitations/accept`, `/team` (+ invitations and member
  actions), `/audit-logs`. All audited; denials audited.
- `pnpm admin:bootstrap` for the initial administrators.
- **Web:**
  - real sign-in, two-step verification (TOTP enrolment/verify), invitation
    acceptance, password recovery (no account enumeration);
  - the re-authentication dialog;
  - Team (S-15) and Activity (S-16) screens;
  - a 401 from the API signs the user out.
- **Safety:** the test harness refuses servers that host non-test billing databases.
  The bundle guard rejects Supabase secret keys.
- Decision record D03; IMP-06/07 task documents; the plain-language guide.

### Added: IMP-05 CI, secret scanning and environments (implemented; provider setup blocked)

- `.github/workflows/ci.yml`: quality, PostgreSQL 17 integration, browser tests (dev
  build and production build), gitleaks (history and files) and `pnpm audit`. Actions
  are pinned by commit SHA (3-day release-age rule), the image by digest and gitleaks by
  SHA-256. No secrets.
- `.github/workflows/migrate-staging.yml`: manual, `staging`-environment-gated
  migrations. The migration identity is never given to services.
- Environment separation: `APP_ENV` must equal the database's `billing.environment`
  marker. Readiness fails and `deploy-migrate` refuses otherwise.
- `render.yaml` (staging API and worker) and `apps/web/vercel.json` (SPA and security
  headers; mirrored by `vite preview`).
- `pnpm ci:local`, `pnpm scan:secrets`, `pnpm check:bundle`, `pnpm test:e2e:prod`, and
  `.gitleaks.toml`.
- Docs: SPIKE-01 (provider compatibility) and `docs/runbooks/environments.md`.

### Added: IMP-04 UI shell (implemented, awaiting review)

- Tailwind 4 semantic tokens (UXD §03–04); shadcn/ui-style components; the component
  catalogue (`/dev/components`, development builds only).
- App shell:
  - skip link and header;
  - 240px sidebar collapsible to 64px, and a focus-trapped drawer below 1024px;
  - focus moves to the page title after navigation.
- Routes for all S-01–S-17 screens as placeholders, with a session guard, a role guard
  and a release scope (P1 hidden in MVP). No fake amounts.
- Synthetic test users in development builds only.
- TanStack Query (status card) and Zustand (UI state).
- Vitest, Testing Library and Playwright with axe at 320px and 1440px.

### Added: IMP-03 API v1 contracts (implemented, awaiting review)

- `@billing/validation`: Zod 4 primitives (decimal strings, ISO dates, UUIDs, currency
  codes), the error catalogue and envelope, data and list envelopes, `ListQuery`
  (25/100), `RevisionAction` and `Idempotency-Key`.
- An OpenAPI 3.1 document generated from Zod, committed as
  `docs/contracts/openapi.v1.json` with a drift test.
- API:
  - the `/api/v1` router with a fail-closed auth gate and permission guard;
  - request validation (400/422 with field paths) and response-contract validation;
  - signed, filter-bound cursors;
  - a CORS allowlist, security headers and a single error handler.
- Config `API_CORS_ORIGINS` and `API_CURSOR_SECRET`.

### Added: IMP-02 database foundation (implemented, awaiting review)

- `database/` package (`@billing/database`): PostgreSQL 17 target, Prisma 7.10.1
  migrations (`prisma migrate deploy` as the migration identity only).
- M01a migration: private `billing` schema (asserted, migrator-owned), PUBLIC revoked,
  runtime identities limited to `USAGE` (no DDL), PUBLIC `EXECUTE` revoked on future
  functions, Supabase browser roles denied.
- Identities `billing_migrator`, `billing_api`, `billing_worker` and `billing_support`
  (least privilege), with automated provisioning for local and test databases and a
  draft runbook for staging and production.
- `database/grants.manifest.json`, compared exactly with the live database by
  integration tests.
- Synthetic fixture framework: deterministic IDs, idempotent, transactional, guarded
  by the persisted `billing.environment` local/test marker.
- Isolated PostgreSQL integration harness and `pnpm test:integration` (38 tests).
- Local database commands: `pnpm db:up`, `db:down`, `db:status`, `db:migrate:dev`,
  `db:seed:test` and `db:reset:local`. Data and credentials live in git-ignored
  `.local/`.
- API and worker: `database` readiness check through their own runtime identities.
  They refuse the migrator identity, require the URL in production, and require TLS
  for remote hosts.
- Web status page lists readiness checks ("Database: Connected"). `pnpm smoke` now
  runs 11 checks.
- ADR-0002, IMP-02 task documents and the plain-language guide
  `docs/guides/IMP-02-explained-simply.md`.

### Changed: IMP-02

- `pnpm-workspace.yaml`: `database` added to the workspace; reviewed install scripts
  (`@prisma/engines` allowed, `prisma` denied).
- Worker health server supports asynchronous readiness checks.
- API and worker `dev`/`start` load `.local/db.env` when present; real environment
  variables take precedence.

### Added: IMP-01 foundation (implemented, awaiting review)

- pnpm workspace (`apps/web`, `apps/api`, `apps/worker`, `packages/shared`) with a
  committed `pnpm-lock.yaml`.
- Runtime and toolchain pinning: Node 26.14.0 LTS (`.nvmrc`, `.node-version`,
  enforced `engines`), pnpm 12.24.0 (`packageManager`) and exact dependency versions.
  See ADR-0001.
- Supply-chain controls: 3-day `minimumReleaseAge` with no exemptions; dependency
  lifecycle scripts denied (`allowBuilds`).
- API: Express 5 with `/health/live` and `/health/ready`, UUID request IDs, JSON access
  log without query strings, a provisional error envelope, and graceful shutdown.
- Worker: runner loop with heartbeat-based readiness, a health server, and graceful
  shutdown. No job processing yet.
- Web: React 19 / Vite 8 status page with an accessible live region; static
  `/health.json`; dev and preview proxy for API probes.
- Shared: health payload contract and a platform-neutral structured logger.
- Quality: `pnpm check` (ESLint strict type-checked with zero warnings, Prettier,
  strict TypeScript, Vitest; 28 unit tests) and `pnpm build`.
- Documentation: README with documented commands, an `AGENTS.md` draft, ADR-0001,
  IMP-01 task documents, task register, project status and traceability matrix.
- `.env.example` separating browser-public `VITE_*` values from server-only settings.

### Fixed: Sprint 1 environment blocker (documentation only)

- Documented the resolution of `ERR_PNPM_UNSUPPORTED_ENGINE` on Node 25.9.0 (machine
  upgraded to Node 26.14.0; no configuration, lockfile or dependency changes):
  `docs/progress/SPRINT-01-ENVIRONMENT-RESOLUTION.md`,
  `docs/testing/SPRINT-01-testing-report.md` and gate evidence.
- README: Node installation methods, environment checks, troubleshooting for the
  engine error, and the runtime rule for future CI, Docker and deployment.

### Added: testing aids

- `pnpm smoke` (`scripts/smoke.js`): read-only PASS/FAIL check of a running system
  (9 checks across API, worker and website). Exits 1 on any failure.
- Plain-language guide for non-technical readers: `docs/guides/IMP-01-explained-simply.md`.

### Changed

- `.gitignore` now also excludes `node_modules`, build output, `.env*` (except
  `.env.example`), coverage, logs and editor folders.
