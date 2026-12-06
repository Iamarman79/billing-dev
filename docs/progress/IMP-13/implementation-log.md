# IMP-13: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- `packages/tax-engine/src/context.ts`: `resolveTaxContext`, `INVOICE_MODES`,
  `OUTSIDE_INDIA`; returns `issues` (path, code, message), `supplyType` and
  `documentType`.
- Reuses `isGstStateCode` (validation) and the exact decimal compare (billing engine).
- Found and fixed while writing it: I first compared rates with `parseFloat`; replaced
  with the exact decimal compare before testing.
