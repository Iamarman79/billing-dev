# IMP-12: Testing report

`packages/billing-engine`: **16 tests, PASS** (also within the full `pnpm ci:local` run).

- **SRS-005 §07 fixtures** (proposed, pending finance approval):
  - 10,000 INR intra-state → CGST 900 + SGST 900 = 11,800;
  - inter-state → IGST 1,800 = 11,800;
  - 10% discount (line or document) → 9,000 base, 810 + 810, total 10,620;
  - three equal lines with a 0.01 document discount → exactly 0.01, on one stable line;
  - USD 2,000 export at 85 → 170,000 INR.
- **Ties and JPY:** 0.50 × 9% = 0.045 → 0.05; JPY 1,235 × 10% = 123.5 → 124; 1000.5 →
  1001 yen; JPY refuses fractional discount amounts; largest-remainder and id
  tie-breaks.
- **No binary floats:** 0.1 + 0.2 is exactly 0.30.
- **Validation with field paths:** exponent notation, zero quantity, negatives, a
  discount above gross, a percentage above 100, a rate above 100, currency mismatch,
  excess decimals, duplicate ids, overflow, a document discount above the total.
- **Determinism:** identical per-line results when lines are reordered; 500 seeded
  random invoices (INR, USD, JPY) keep every reconciliation exact: allocations =
  document discount; taxable = gross − discounts; total = taxable + tax; line tax =
  components; breakdown = tax total.
