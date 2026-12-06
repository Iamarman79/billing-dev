# IMP-20: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- `apps/web/src/pages/invoices/{invoice-detail-page,invoice-review-page}.tsx`; routes
  `/invoices/:id` and `/invoices/:id/review`.
- **Found and fixed by axe:** the totals list used invalid markup for screen readers.
- Playwright config: `--bypass-lock`, so browser tests run beside `pnpm dev` (Vite 8
  refused a second server).
