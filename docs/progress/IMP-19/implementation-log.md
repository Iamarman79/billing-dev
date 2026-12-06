# IMP-19: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- **Renderer: `playwright-core` 1.65.1** (already pinned) instead of Puppeteer: same
  Chromium engine, no new dependency or install script. **Decision for review.**
- New dependency `@fontsource/noto-sans` 5.3.0 (OFL-1.1), which passed the supply-chain
  policy.
- `@billing/shared/server` (new, Node-only entry): field cipher (moved from the API) and
  the local object store. The browser entry is unchanged; the bundle guard passes.
- API settings: `OBJECT_STORE_DIR`; worker settings: `OBJECT_STORE_DIR`,
  `DATA_ENCRYPTION_KEY`, `PDF_BROWSER_PATH`. Development defaults to `.local/objects`.
- API: `publicRoutes` hook (only the signed file route).
- CI: Chromium is installed in the integration job.
- **Found and fixed:**
  - the template fingerprint first used the function's source text (different between
    source and build); it now uses the rendered reference HTML, identical in both;
  - a document stayed "queued" when its invoice wasn't issued; it now shows FAILED.
