# IMP-04: Implementation log

All work was done on 2026-12-02. Nothing is committed.

## Built

- Dependencies, all exact and past the 3-day gate:
  - react-router 8.5.3
  - @tanstack/react-query 5.108.4
  - zustand 5.1.0
  - tailwindcss and @tailwindcss/vite 4.3.5
  - @radix-ui/react-slot 1.5.0 and react-dialog 1.3.1
  - class-variance-authority 0.7.1, clsx 2.1.1, tailwind-merge 3.7.1
  - lucide-react 1.84.0
  - test tooling: @testing-library/react 16.3.3, user-event 14.6.13, jsdom 31.0.1,
    @playwright/test 1.65.1, @axe-core/playwright 4.14.1
  - none required lifecycle scripts.
- `apps/web/src/`:
  - `styles.css` (tokens) and `lib/cn.ts`
  - `components/ui/*` (8 primitives) and `components/shell/*` (shell, nav, icons)
  - `app/screens.ts` (inventory), `app/router.tsx` (guards), `app/session.tsx`,
    `app/release.ts`, `app/ui-store.ts`
  - `pages/*`: sign-in, entry placeholders, screen placeholder, dashboard, access
    denied / not found, system status, component catalogue
- The old single-page `App.tsx` was replaced; its status card lives on as
  `SystemStatusCard`.
- Vite now has the Tailwind plugin, an `/api/` dev proxy and a `WEB_DEV_PORT` override.
- Playwright config, `e2e/` specs, `pnpm test:e2e`, and `scripts/check-web-bundle.js`
  (`pnpm check:bundle`).
- Chromium headless shell was downloaded by Playwright to `~/Library/Caches/ms-playwright`.

## Issues found and fixed

| #   | Issue                                                                                                     | Fix                                                                                                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `tailwind-merge` would treat custom sizes such as `text-h1` as colours and drop them.                     | Extended its config with the type scale.                                                                                                                                          |
| 2   | The production bundle still contained the dev catalogue and the fixture storage key.                      | The catalogue is lazily imported behind `import.meta.env.DEV`, and the storage access is guarded. The bundle check finds 0 markers, and a planted leak is caught (negative test). |
| 3   | After signing in, the "already signed in" redirect fired before the requested page (unit test caught it). | The login route honours the same safe `next` path.                                                                                                                                |
| 4   | Sign-out kept `?next=` for the next person (E2E caught it).                                               | An explicit sign-out flag makes the guard send you to a plain `/login`.                                                                                                           |
| 5   | After sign-in, keyboard focus was lost.                                                                   | One-shot, in-memory flag: focus moves to the page title after sign-in. History state was tried first, but it survived reloads.                                                    |
| 6   | React StrictMode double-runs effects, so the "skip first render" focus guard misfired.                    | The guard compares previous and current paths.                                                                                                                                    |
| 7   | 6 lint findings.                                                                                          | Fixed.                                                                                                                                                                            |
