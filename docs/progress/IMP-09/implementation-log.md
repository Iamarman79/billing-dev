# IMP-09: Implementation log

2026-12-02, branch `feature/imp-06-07-identity`. Committed in `ca395c9`.

- **Validation:** `packages/validation/src/directory.ts`, which covers client, contact,
  address, service and category contracts and `DirectoryQuery`. A registered Indian
  client's GSTIN is checksum-validated. `ServiceCategoryUpdate` moved here from the
  routes so the contract documents it.
- **API:** `directory/{repository,routes}.ts`.
  - Keyset paging on `(lower(name), id)`; cursors are signed and bound to their filters.
  - `selectableClient()` refuses archived clients (for IMP-14 drafts).
  - Contact and address changes bump the client revision.
  - Prices are returned as exact decimal strings (`10000.5` → `10000.50`).
- **OpenAPI:** client, service and category paths added; regenerated.
