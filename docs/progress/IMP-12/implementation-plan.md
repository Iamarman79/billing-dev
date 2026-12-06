# IMP-12: Implementation plan

| Field      | Value                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-12. Sprint 3 (E03), 3 days estimated                                                                                              |
| Work       | "Implement Decimal billing engine: discount allocation, minor units, component rounding, overflow validation, versioned calculation." |
| Depends on | IMP-11                                                                                                                                |
| Acceptance | "Finance-approved fixtures including ties and JPY, no binary-float totals; deterministic output. SR-05.2/4; AT-05/08."                |

## Scope

- New package `packages/billing-engine` (TRD-002 TR-02: pure, no I/O).
- Exact arithmetic on BigInt fixed-point values. JavaScript numbers are never used for
  amounts, and no new dependency was needed.
- SRS-005 §07 proposed policy, step by step: gross → line discount → round to minor
  units → proportional document-discount allocation (largest remainder, line-id
  tie-break) → per-component half-up tax → totals.
- Overflow and precision validation with field paths; currency mismatch rejection.
- Versioned output: `billing-engine/1`, rounding policy `HALF_UP_COMPONENT`.
- FX conversion helper (`convert`) for reporting/statutory equivalents.
