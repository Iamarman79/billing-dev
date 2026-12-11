# IMP-08: Completion report

**Status: Partially implemented. Verified locally, awaiting review.** _Not Done._ Committed in `ca395c9`. Templates are not built (see below).

| Acceptance clause                           | Verdict                                                                                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version company details                     | Met. Draft → publish; published versions immutable (trigger); issued documents will reference a version.                                                        |
| Registrations, banks, currencies, sequences | Met.                                                                                                                                                            |
| **Templates**                               | **Not met.** Document/PDF template choice and a logo are not built. They belong with document generation; I recommend moving them to IMP-18/19 (your decision). |
| Approved versions only                      | Met. Only published company versions and approved registrations count.                                                                                          |
| Audit changes                               | Met. Every change audited; tax IDs masked; account numbers never logged.                                                                                        |
| Pending legal config blocks issue           | Met for the check (`/settings/readiness` lists the blockers). Issuing doesn't exist yet: IMP-17 must refuse while blockers remain.                              |
| AT-02/21                                    | Contributing; AT-02 final regression is later per the spec.                                                                                                     |

## Decisions for review

1. **Encryption key:** one local key in `.local/db.env`. Staging and production need a
   key in the secret store, plus a rotation plan (the stored key id supports
   re-encryption). Losing the key makes stored account numbers unreadable.
2. **Numbering defaults:** `INV/26-27/0001` style. Finance should confirm the format
   (D02), including whether numbers restart each financial year.
3. **Readiness** asks only for a published company, an approved registration valid today
   and an invoice sequence for the current year. Finance may want more (e.g. a bank
   account).
4. **Mandatory reviews:** the migration and its grants (no DELETE; column grants for
   support).

## Addendum (2026-12-11): logo and uploaded invoice templates

- Logos: static SVG only (migration `20261215090000_m04d_svg_logo`, commit 19b81dd).
- Uploaded templates: admins upload HTML or SVG templates with placeholders, preview them (sandboxed, PREVIEW watermark) and activate them. Rows are immutable; activations are append-only. Each invoice freezes its template id at issue, and the worker renders it in offline Chromium with JavaScript disabled. Scripts, external URLs, event handlers and similar are rejected.
- Migration `20261216090000_m04e_custom_templates` plus grants: **human review mandatory**.
- LaTeX upload is deferred until installing Tectonic is approved.
- Accountant check of a PDF from a custom template (GST content) is pending.
- Tests: invoice-templates unit (custom.test.ts), web (uploaded-templates.test.tsx), API integration (lifecycle.test.ts). Full `pnpm ci:local` result is recorded in the commit for this change.
