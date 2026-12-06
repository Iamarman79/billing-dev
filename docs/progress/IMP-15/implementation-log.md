# IMP-15: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- `apps/web/src/pages/invoices/{invoices-page,invoice-editor-page,invoice-shared}.tsx`;
  routes `/invoices`, `/invoices/new`, `/invoices/:id/edit`.
- API: `GET /invoices/options`; invoice list now includes the official number; the
  API client sends custom headers.
- **Found and fixed by the browser tests:** native drop-downs widened the page at 320px
  (fixed once in the shared select); headings were missing in the loading and error
  states.
