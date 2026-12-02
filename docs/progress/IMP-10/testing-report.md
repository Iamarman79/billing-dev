# IMP-10: Testing report

Full pipeline: `pnpm ci:local` → **ALL CI CHECKS PASSED** (2026-12-02). Summary in
[evidence/ci-local-summary.txt](evidence/ci-local-summary.txt).

| Suite                                     | Result                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| Unit, all packages                        | PASS, 259. Web 132 (115 existing incl. every route × role, plus 17 new). |
| Integration, real PostgreSQL 17           | PASS, 107. Database 65, API 42.                                          |
| Browser (Playwright, 320px and 1440px)    | PASS, 63 passed, 3 skipped (the skips are existing desktop-only cases).  |
| Production build and security headers     | PASS, 2.                                                                 |
| Secret scan (gitleaks, history and files) | PASS, no leaks found.                                                    |
| Dependency audit                          | PASS, no known vulnerabilities.                                          |

**New web tests (17):**

- **Clients:** viewers can't create; search and archived filter build the right
  queries; a GSTIN typo is flagged on the field before saving; create sends the exact
  body and shows the duplicate warning with links; server field errors appear next to
  the field.
- **Client details:** archive needs a reason and sends the current revision; a
  concurrent edit is explained and the client reloaded; "back to your draft" carries the
  `clientId`, never for archived clients; `returnTo` accepts internal paths only.
- **Services:** prices shown exactly (`₹10,000.123456`); a malformed price ("1,500")
  blocks saving; viewers get no edit controls.
- **Settings:** readiness blockers with "Fix this" links; adding a GST registration
  takes the state code from the GSTIN; the base currency can't be disabled; numbering
  preview and the 16-character rule; the next number can't move backwards; Finance
  gets "Access denied".
- **Client picker:** asks for active clients only; "Create a new client" keeps the
  return path.

**New browser tests (16, 8 × 2 sizes):**

- all six new screens are axe-clean (WCAG 2.2 AA), show data and have no sideways
  scroll at 320px;
- the new-client dialog keeps focus inside, announces a GSTIN typo and returns focus;
- the numbering dialog previews and blocks over-long numbers.

**Not run:** a manual walk-through with your real sign-in (the guide has a checklist)
and a manual screen-reader pass.
