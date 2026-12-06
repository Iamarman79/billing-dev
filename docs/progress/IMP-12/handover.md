# IMP-12: Handover

- Call `calculate()` only on the server (ADR-04). The editor shows server results.
- Persist results as returned (strings at currency scale). Store `calculationVersion`
  and `roundingPolicy` in the snapshot at issue (IMP-16).
- Changing any rule means a new `CALCULATION_VERSION`. Never change results for an
  existing version.
