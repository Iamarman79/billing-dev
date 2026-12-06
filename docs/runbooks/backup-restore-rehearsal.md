# Runbook: backup and restore rehearsal (local)

_IMP-24. Status: draft, awaiting review._

**Purpose:** prove that a backup of the billing database can be restored and is
internally consistent before we rely on backups for real data.

## Run it

```sh
pnpm db:up
pnpm db:backup:check
```

## What it does

1. `pg_dump --format=custom` of `billing_dev` to `.local/backups/billing_dev-<time>.dump`.
   The folder is git-ignored and the file is readable only by you (0600).
2. Creates `billing_restore_check` (dropping any leftover copy) and runs
   `pg_restore --exit-on-error` into it.
3. Checks the copy:
   - no migrations pending;
   - row counts equal the original for users, clients, services, invoices, invoice
     lines, snapshots, document numbers, payments, allocations and the audit log;
   - no invoice paid beyond its total; no payment over-allocated or still allocated
     after a reversal;
   - every issued invoice has a number and a snapshot; snapshot totals add up.
4. Drops the copy, whether the checks pass or fail. The backup file is kept.

The original database is only read. Exit code is non-zero if any check fails, with
the list of failures.

## Housekeeping

Backups accumulate in `.local/backups`. Delete old ones by hand when you no longer
need them. They contain everything in your local database.

## Not covered (needs staging, IMP-05)

- The hosting provider's point-in-time recovery and retention.
- Restore time against the recovery-time objective (IMP-007 §10).
- Restoring into a new environment with fresh role passwords.
