# IMP-12: Implementation log

2026-12-03, branch `feature/imp-12-14-calculation-drafts`. Not committed.

- `packages/billing-engine/src/decimal.ts`: parse (rejects exponent notation, signs,
  separators, excess scale, more than 14 integer digits), add/sub/mul, exact
  percentage, compare, half-up rounding, fixed formatting.
- `packages/billing-engine/src/calculate.ts`: `calculate` and `convert`;
  `CalculationError` carries `{path, code, message}` issues.
- No float operations on amounts anywhere in the engine. Rate comparisons in the tax
  engine also use the exact decimal compare.
