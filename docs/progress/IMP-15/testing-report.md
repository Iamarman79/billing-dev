# IMP-15: Testing report

Full `pnpm ci:local` on 2026-12-03: **ALL CI CHECKS PASSED**: 315 unit, 184 integration (97 database, 77 API, 10 worker), 73 browser passed / 3 skipped, 2 production-build checks, bundle guard, gitleaks and audit clean. Summary: [IMP-20 evidence](../IMP-20/evidence/ci-local-summary.txt).

**Screen tests:**

- The list shows official numbers and server totals; viewers can't create.
- "New invoice" makes one draft with an Idempotency-Key and opens the editor.
- Autosave sends the whole draft with its revision and shows server totals.
- **Conflict:** the banner keeps your text; "keep mine" saves over the latest revision.
- Blockers are listed and shown beside the fields; Submit is enabled only when complete.

**Browser (axe + 320px):** list and editor clean at 320px and 1440px.

**Not run:** a 200-line editing session in a real browser for performance (the API, PDF
and HTML handle 200 lines; editor speed at 200 lines is not measured).
