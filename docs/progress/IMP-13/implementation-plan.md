# IMP-13: Implementation plan

| Field      | Value                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-13. Sprint 3 (E03), 3 days estimated                                                                                                    |
| Work       | "Implement tax-context strategy: GST split, non-GST classification, eligible export/LUT, statutory vs reporting FX, effective-date guards." |
| Depends on | IMP-11, IMP-12                                                                                                                              |
| Acceptance | "Missing approved rules block issue; invalid combination returns field paths; FX snapshot inputs validated. SR-05; AT-05/06/08."            |

## Scope

- New package `packages/tax-engine`: `resolveTaxContext(facts)`. It is pure; the API
  loads the approved rows.
- **GST:** intra-state = CGST + SGST/UTGST at equal rates; inter-state = IGST; CESS
  optional; the place of supply is compared with the registration state.
- **Non-GST:** exempt, nil-rated or non-GST rules only; no tax charged by toggling;
  the document type is a bill of supply (registered) or an invoice (unregistered).
- **International:** outside-India place of supply, a foreign recipient and recorded
  eligibility evidence. LUT needs an approved authorization for the same registration,
  valid on the date, plus a declaration. IGST-paid exports use IGST only; the two are
  never mixed.
- **FX:** foreign-currency invoices need a reporting rate and, for GST suppliers, a
  statutory rate; the direction must be base per invoice currency, dated no later than
  the invoice.
- **Effective-date guards** on registrations, rules, LUTs and rates; reverse-charge
  consistency.
