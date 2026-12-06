# IMP-18: Handover

- A real adapter implements `IrpAdapter` (`register`, `lookup`). Throw
  `IrpUnknownOutcome` on timeouts after sending and `IrpUnavailable` before sending.
- New job types: write idempotent handlers. List non-repeatable types in `reviewTypes`.
