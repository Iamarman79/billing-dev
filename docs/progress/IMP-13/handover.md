# IMP-13: Handover

- IMP-17 (issue) must call `resolveTaxContext` inside the issue transaction and refuse
  while `issues` is non-empty. Freeze `supplyType`, `documentType`, the rule versions and
  both rates into the snapshot (IMP-16).
- Tax-profile, LUT and exchange-rate **settings screens** are not built yet (the rows can
  only be created by tests and the TEST seed). Plan them with IMP-15 or as a follow-up;
  real invoices need them.
