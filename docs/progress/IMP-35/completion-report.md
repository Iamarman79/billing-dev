# IMP-35: S-14 reports UI, notifications, integrated accessibility regression

**Status: Partially implemented.** The reports screen and the v1 regression are done and verified locally. The notifications part is **blocked on IMP-33** (email provider). _Not Done._ Not committed.

**Acceptance (IMP-007):** "All 17 screen families reachable by correct roles; keyboard and reflow checks." AT-16/19/20/26; SR-13–16.

| Part                                        | Result                                                                                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-14 reports, drill-down, export            | **Done** (release scope `v1`).                                                                                                                                                                                |
| 17 screen families reachable by right roles | **Met** in a real browser. The 15 signed-in families (S-03–S-17) are each allowed or denied for all four roles, as the screen registry says. S-01 and S-02 are public and covered by the existing suite.      |
| Keyboard and reflow checks                  | **Met for every P1 route.** axe (WCAG 2.2 AA) and no horizontal scroll at 320px and 1440px for S-06, S-12, S-13, S-14 and the S-17 notifications route; a keyboard-only report run on S-14.                   |
| Notifications and their settings            | **Not done; blocked.** Reminder rules and sender settings need IMP-33, which waits on the email-provider choice. `/settings/notifications` is still the placeholder (it passes axe and reflow, nothing more). |

## Built

### S-14 Reports (`/reports`, Finance, Admin and Viewer; scope v1)

- **Choosing a report:** six reports, each with a one-line description. Viewers only see the three that contain no payment data, matching the API rule.
- **Filters:** an "As of" date for aging, or From/To for the other reports (default: the financial year to date), plus client and currency. A statement asks for a client before sending anything.
- **Totals:** shown per currency, never summed across currencies. The table follows, with a caption and a scrollable, keyboard-focusable region. Amounts are right-aligned and formatted in their own currency; reporting-currency columns use the reporting currency.
- **Drill-down:** each aging row links to its invoice, and each billed-and-collected row to its client. The API supplies the links, and they never appear in exports.
- **Large reports:** above 500 rows, a notice says how many are shown and that totals cover them all.
- **Definitions:** "How these figures are calculated" shows the API's definitions, including those still awaiting approval.
- **Downloads:** **Download CSV** and **Download Excel**, for roles with `report.export`. They post exactly the filters that were applied. Failures are shown in place.

### API addition

`Report.links` gives `{ kind: 'invoice' | 'client', ids[] }`, matched to the rows, for drill-down. OpenAPI was regenerated.

### Integrated v1 regression

- New Playwright project, `playwright.v1.config.ts`. It runs its own server on port 5180 with `VITE_RELEASE_SCOPE=v1`, at 320px and 1440px.
- Wired in as `pnpm test:e2e:v1`, in both `scripts/ci-local.sh` and the GitHub `e2e` job.
- This closes the gap reported for IMP-27, IMP-29 and IMP-32: there were no browser checks for the P1 screens.

### Supporting changes

Development fixture sessions now mirror the seeded report grants: Admin and Finance get `report.export`, and Viewer gets `report.read`. These fixtures affect what the UI shows; the API enforces permissions regardless.

## Files

- `apps/web/src/pages/reports/reports-page.tsx` (new); `apps/web/src/app/router.tsx` (route).
- `apps/web/src/lib/api.ts`: `apiDownload`.
- `apps/web/src/app/permissions.ts`: fixture grants.
- `apps/web/test/reports-screens.test.tsx` (4).
- `apps/web/playwright.v1.config.ts`, `apps/web/e2e-v1/v1-screens.spec.ts`; `tsconfig.json`, `package.json`, `scripts/ci-local.sh` and `.github/workflows/ci.yml` updated.
- `apps/api/src/reports/reports.ts`, `packages/validation/src/reports.ts`: drill-down links; integration test extended.

## Evidence

- **Component tests, 4/4:**
  - aging with totals, notes and an invoice link;
  - export posts the same filters as the view and saves the file;
  - statement without a client is blocked locally, period reports send from/to, and API errors are shown;
  - viewer sees three reports and no export, and staff are denied.
- **Browser (v1 scope), 32 passed, 4 skipped.** The skipped tests are the role matrix, which runs once at desktop width by design.
  - All P1 routes pass axe and reflow at both widths.
  - S-14 works keyboard-only, with the drill-down link and export buttons.
  - The role matrix passes for Admin, Finance, Staff and Viewer.
- **API integration:** the reports test now also checks drill-down IDs, and that they never leak into rows.
- **Full `pnpm ci:local`:** see the final section.

## Not done

- **Notifications (blocked on IMP-33):**
  - reminder rules;
  - opt-in and suppression;
  - sender settings;
  - the `/settings/notifications` screen.
- **No manual screen-reader pass** of the P1 screens. This is shared with approval #20.
- **Not exercised against a real API in a browser.** Every browser test uses a mocked API with synthetic data.
- **No usability pilot.**

## Full local CI

`pnpm ci:local`: **ALL CI CHECKS PASSED** (2026-12-07).

| Suite       | Results                                                                 |
| ----------- | ----------------------------------------------------------------------- |
| Unit        | web 210, api 63, plus the unchanged package suites                      |
| Integration | database 99, worker 10, api 119                                         |
| E2E         | P0 93 passed, 3 skipped; v1 32 passed, 4 skipped; production checks 2/2 |
