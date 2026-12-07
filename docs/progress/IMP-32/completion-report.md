# IMP-32: S-13 recurring schedule screens

**Status: Implemented, verified locally (automated); manual test pending.** _Not Done._ Not committed.

**Acceptance:** "Month-end and missed runs visible; retry linked to same occurrence." **Met** in component tests.

## Built (release scope `v1`)

- **List:** name, client, cadence ("Quarterly", "Every 2 weeks"), time zone, next run, status, and a "need review" count. Also a **Prepare due drafts now** button.
- **New / change:**
  - name, client, registration and terms;
  - every N days, weeks, months or years;
  - day of month, with the month-end hint;
  - start and end dates, and time zone;
  - lines and notes.
  - Editing only while the schedule is a draft or paused.
- **Detail:**
  - Activate, Pause, Resume, Edit and Archive;
  - a "Drafts only" notice;
  - a review alert;
  - a runs table with status, a link to the draft invoice and the error reason, plus **Prepare draft** (idempotent retry of the same occurrence; disabled unless active) and **Skip** (with a reason);
  - upcoming dates after month-end adjustment.
- Finance and Admin only (staff and viewers are denied).

## Evidence

- `recurring-screens.test.tsx` 5/5:
  - list;
  - review, then prepare draft (one request) and a link to the draft;
  - skip with a reason;
  - paused shows Resume and Edit, with Prepare draft disabled;
  - staff and viewers are denied.

## Not done

- No Playwright (axe/320px) run for S-13. The browser suite runs the P0 scope, the same as the other P1 screens (S-06 and S-12). That gap is shared and open.
- No manual screen-reader pass.
