# IMP-29: S-06 quotation list, editor and detail

**Status: Implemented, verified locally (automated); manual test pending.** _Not Done._
Not committed.

**Acceptance:** "Draft preserves source; acceptance revision visible." **Met:**

- the converted draft links to its quote version (`source_quote_version_id`) and the
  quote shows **Open invoice**;
- the accepted revision, date, evidence and recorder are shown;
- the revision history is listed.

## Built (release scope `v1`: `VITE_RELEASE_SCOPE=v1 pnpm dev`)

- **Quotations** list: number, revision, client, valid until, estimated total, status.
- **New / change quotation**: client, registration, dates, lines (description,
  quantity, price, tax rule), notes. Changing a shared quote warns that a new revision is
  created and the acceptance cleared.
- **Detail**: **Mark as shared**, **Record acceptance** (dialog naming the exact
  revision, date and evidence), **Declined** (with reason), **Convert to invoice**
  (opens the new draft), **Revise**, expired warning, estimated totals and revisions.

## Evidence

- `quote-screens.test.tsx` 3/3:
  - acceptance sends the exact revision, then conversion navigates to the draft;
  - an expired quote has no accept button and shows its revisions;
  - viewers are denied.
- The v1 screen sweep in `app.test.tsx` now covers the new routes for every role.
  Web unit tests 189/189.
