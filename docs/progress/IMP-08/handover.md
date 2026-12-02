# IMP-08: Handover

- **Issuing (IMP-17):** call the settings repository's `readiness()` and refuse to issue
  while `ready` is false. Snapshot the published company version id and the approved
  registration on the invoice.
- **Numbering (IMP-16):** allocate from `invoice_sequences` inside the issuing
  transaction (`UPDATE … SET next_value = next_value + 1 … RETURNING`). The trigger
  refuses backward moves; never reuse a number.
- **Business dates:** use `localDate(now, company timezone)` and `financialYearOf`, never
  `toISOString()` dates.
- **Encryption:** `createFieldCipher(DATA_ENCRYPTION_KEY)`. Store only `v1:` ciphertext
  plus a masked value; never log or return the plain value.
- **Templates:** not started (see the completion report).
