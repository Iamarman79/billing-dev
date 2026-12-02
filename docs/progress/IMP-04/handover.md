# IMP-04: Handover

## Try it

1. Run `pnpm dev` and open <http://127.0.0.1:5173>.
2. Choose a test user (Administrator, Finance, Staff or Viewer).
3. Sign in as different roles to see what each role can open.
4. The component catalogue is at `/dev/components` (development builds only).
5. Set `VITE_RELEASE_SCOPE=v1` to also show the P1 screens.

## Building a real screen (IMP-07 onward)

1. Keep its entry in `src/app/screens.ts` and update `access` once the role policy (D03)
   is approved. Server permissions remain authoritative.
2. Replace `ScreenPlaceholder` for that route in `src/app/router.tsx` with the real page.
   Start the page with `PageHeader`, which provides the focusable H1.
3. Fetch data with TanStack Query; never put server data in Zustand. Show loading and
   failed states explicitly, and never show 0 for a failure.
4. Parse API errors with `ErrorEnvelope` from `@billing/validation`.
5. Add Testing Library tests, and extend `e2e/shell.spec.ts` (axe + 320px).

## IMP-07 (authentication)

Implement real sign-in inside `SessionProvider`. Keep the `FIXTURE_SESSIONS_ENABLED`
guard (DEV only) and the "clear query cache on sign-out" behaviour.
`pnpm check:bundle` must stay green.
