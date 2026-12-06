# IMP-13: Testing report

`packages/tax-engine`: **16 tests, PASS**. Each starts from a valid invoice and changes
one thing:

- **GST:** intra 27→27 is valid; inter 27→29 needs IGST (wrong split → path); unequal
  halves and three-way splits rejected; place of supply required and must be a valid
  code; exempt-only invoices are bills of supply; export rules refused in domestic mode.
- **Missing or unapproved rules block:** no rule, a draft rule, not yet effective,
  expired, wrong document type; the registration is not approved or not valid; no date
  or mode.
- **Non-GST:** taxable rules refused; an unregistered supplier must use non-GST and
  issues a plain invoice.
- **Exports:** a complete LUT export is valid; no eligibility evidence, an Indian
  recipient, an Indian place of supply or a domestic rule each fail; LUT missing, not
  approved, for another registration, expired, or without a declaration each fail;
  IGST-paid exports are valid; mixing is refused.
- **FX:** both rates required; wrong direction, wrong purpose and a rate dated after
  the invoice each fail; base-currency invoices take no rate.
- **Reverse charge:** the flag must match the lines, both ways.
