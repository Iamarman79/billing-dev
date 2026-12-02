# IMP-07: Implementation log

2026-12-02, branch `feature/imp-06-07-identity`. Committed in `ca395c9`.

- **Added:**
  - `@supabase/auth-js` 2.119.2 (auth-only library, smaller than the full SDK);
  - `zod` in web;
  - `lib/{supabase,api,errors,use-api}.ts`;
  - `app/{session,reauth}.tsx`;
  - pages `login`, `mfa`, `invite`, `recover`, `team`, `activity`;
  - UI `dialog` and `select-field`.
- **Vite** maps only `SUPABASE_URL` and the publishable key from `.local/supabase.env`
  to `VITE_*`. The bundle guard now also fails on `sb_secret_`, `service_role` or
  `SUPABASE_SECRET_KEY`.
- **CSP** `connect-src` now includes `https://*.supabase.co`.

## Issues found and fixed

| #   | Issue                                                                                                                                                                                       | Fix                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | Test harness lacked the new re-auth provider.                                                                                                                                               | Wrapped.                                                                                         |
| 2   | **Real accessibility bug:** dialogs opened from table buttons didn't return focus on close (no Radix trigger).                                                                              | The dialog remembers the opener and restores it, falling back to the page title. Browser-tested. |
| 3   | **Real 320px bug:** Team page scrolled sideways. Cause 1: grid cards wouldn't shrink below the 640px table. Cause 2: the table's `sr-only` header escaped the non-positioned scroll region. | `min-w-0` on Card; `relative` on scroll regions. Browser-tested.                                 |
| 4   | A recovery-link error asked the user to "request a new link below", but no form was shown.                                                                                                  | The form shows in that state.                                                                    |
| 5   | A test selected a filter `<option>` instead of a table cell.                                                                                                                                | Selectors fixed.                                                                                 |
| 6   | React 19 lint: deprecated `FormEvent`; setState in effects.                                                                                                                                 | `SubmitEvent`; lazy initial state; one justified suppression for the async restore.              |
| 7   | The production-build test assumed sign-in is never configured.                                                                                                                              | Asserts the safety properties in both cases.                                                     |
| 8   | The secret-scan copy failed on a deleted tracked file (macOS rsync has no `--ignore-missing-args`).                                                                                         | Portable existing-file filter.                                                                   |
