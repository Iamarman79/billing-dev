# IMP-31: M04c recurring schedules and occurrences

**Status: Implemented, verified locally; migration review pending.** _Not Done._ Not committed.

**Acceptance (IMP-007):** "Repeated occurrence creates one draft; pause prevents new
draft; never auto-issue. SR-13; AT-19/23." **Met locally** (integration tests below).

## Built

- Migration `20261213090000_m04c_recurring`:
  - `recurring_invoices` (DRAFT → ACTIVE ↔ PAUSED → ARCHIVED, never deleted; terms locked while active);
  - `recurring_invoice_items` (replaceable only while draft or paused);
  - `recurring_occurrences`, with UNIQUE (schedule, date), guarded statuses, and DRAFT_CREATED only with a linked invoice;
  - `invoices.source_occurrence_id` (unique, set once), with at most one source per invoice.
  - Grants are in the manifest.
- `@billing/billing-engine` recurrence dates:
  - day, week, month and year cadences;
  - month-end clamp that keeps the anchor (31 Jan → 28 Feb → 31 Mar);
  - leap years.
- API `/recurring`, guarded by `recurring.manage`:
  - list, create, get and patch;
  - activate, pause, resume and archive;
  - `POST /recurring/run`;
  - per-occurrence `retry` (idempotent) and `skip` (with a reason).
  - Every change is audited (`recurring.*`).
- TX-04 generation: lock the schedule (SKIP LOCKED), insert the occurrence, then create the draft in a savepoint and advance the schedule once. In detail:
  - Draft creation reuses the normal invoice draft code; drafts are dated on the occurrence date and due after the schedule's terms.
  - A failure is recorded as FAILED with a reason.
  - A date more than 3 days late goes to REVIEW (`MISSED_RUN`) instead of being back-filled.
  - Resume continues from the first date on or after today.
  - A schedule past its end date archives itself.
- Scheduler: a timer in the API process runs every `RECURRING_RUN_MINUTES` (default 15; 0 turns it off). It is safe with several instances.

## Evidence

- `recurrence.test.ts`: 7/7.
- `recurring.test.ts` (real PostgreSQL): 6/6, covering:
  - permissions;
  - two concurrent runs, plus a repeat, give exactly one draft per date, and every draft stays DRAFT;
  - paused means no draft;
  - a missed run goes to REVIEW, and generating it twice gives the same draft;
  - a draft that cannot be created is FAILED, then skipped and audited;
  - database guards: duplicate key, link-before-status, no delete, lines locked while active.
- The local DB has been migrated (`pnpm db:up`).

## Deviations and decisions for review

1. **Where generation runs:** in the API process (timer plus button), not the worker. Draft creation needs the API's invoice and tax code. The occurrence key keeps it safe. AGENTS.md says background work belongs in the worker: an engineering lead decides whether to move it (by extracting draft creation into a shared package).
2. **Defaults to confirm (SRS-005 §12, ops/finance):**
   - month-end clamp;
   - 3-day missed-run grace;
   - resume without back-fill;
   - scheduled date used as the invoice date.
3. **Mandatory migration and grants review** for M04c.
