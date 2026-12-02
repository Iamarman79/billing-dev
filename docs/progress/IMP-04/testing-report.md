# IMP-04: Testing report

| Field       | Value                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date        | 2026-12-02                                                                                                                                          |
| Environment | macOS arm64; Node 26.14.0; Chromium headless shell 159 (Playwright 1.65.1)                                                                          |
| Commands    | `pnpm check`, `pnpm build`, `pnpm check:bundle`, `pnpm test:e2e`. The full clean-copy rerun is in the [IMP-05 report](../IMP-05/testing-report.md). |

## Results

| Suite                                           | Result | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inventory (Vitest, node), 6 tests               | PASS   | S-01–S-17 all present; unique paths; only S-01/S-02 public; viewer never gets editing, approval, payment or admin screens; staff kept out of approval, payments and settings; P1 hidden in MVP                                                                                                                                                                                                                                                                                                                                                                                            |
| App (Vitest + Testing Library, jsdom), 97 tests | PASS   | **Every protected route × 4 roles (88 cases):** the allowed role sees its title and ID; others get "Access denied" without the content summary. Also: no session → sign-in with a safe `next`; unknown URLs go to sign-in too; open-redirect attempts rejected; test sign-in lands on the requested page with focus on the H1; P1 routes 404 in MVP; navigation per role; `aria-current`; focus moves to the H1 after navigation; the first Tab is the skip link; one H1 per page; sign-out clears the return path; **no digits or currency symbols in the dashboard or any placeholder** |
| Web API-health (Vitest), 6 tests                | PASS   | Unchanged from IMP-02                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Browser (Playwright), 43 passed, 3 skipped      | PASS   | See below. The 3 skips are by design: desktop-only tests at 320px and vice versa.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm check:bundle`                             | PASS   | 0 dev-only markers or secrets in the public bundle. The negative test with a planted file fails as expected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### Browser tests (320×640 and 1440×900)

- **Public screens:** `/login`, `/invite`, `/recover` and `/system-status` have no axe
  WCAG 2.2 AA violations and no horizontal scroll.
- **14 protected MVP routes (administrator):** exactly one H1, no horizontal scroll at
  320px, no axe violations, and no currency amounts.
- **Viewer denied** `/settings/company` without seeing its content.
- **Sign-out:** protects pages again.
- **Keyboard at 320px:**
  1. Focus is on the H1 after sign-in.
  2. After a reload, the first Tab is the visible skip link, and Enter focuses `<main>`.
  3. The menu button is reachable by keyboard and opens the drawer.
  4. 30 Tabs never leave the drawer (focus trap).
  5. Escape closes it and restores focus to the menu button.
  6. Tab to "Clients", then Enter, navigates and focuses the H1.
- **Target size:** every visible control is at least 24×24 px.
- **Desktop:** the sidebar is visible; collapse and expand work (64px ⇄ 240px);
  collapsed links keep accessible names.

## Not run

- Manual screen-reader testing (VoiceOver or NVDA). UXD §14 requires it; QA should do it.
- 200% text zoom, and the 768px and 1024px viewports. Only 320px and 1440px are
  automated.
- Visual regression baselines.
- Real authentication (IMP-07).
