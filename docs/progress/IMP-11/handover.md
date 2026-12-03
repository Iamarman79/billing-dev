# IMP-11: Handover

- **Apply locally:** `pnpm db:up` applies the migration to your development database
  (forward-only). It is not applied yet, deliberately, until review.
- **IMP-12 (calculation):** write computed values with the line's `tax_total` equal to
  the sum of its `invoice_taxes` in the same transaction (checked at commit). Copy
  `code` and `rate` from the approved component.
- **IMP-14 (draft API):** wrap commands in `runIdempotent` with `idempotencyKeyOf(req)`
  and `requestHash({ route, resourceId, revision, body })`. Reorder lines with
  `SET CONSTRAINTS billing.invoice_items_position_uk DEFERRED`.
- **IMP-18 (worker):** loop `claimJob` → handler (outside any transaction) →
  `completeJob`/`failJob`; call `reclaimExpiredLeases` periodically with the
  non-repeatable types (e.g. IRP registration) in `reviewTypes`.
- **Business dates** are `date` columns; never derive them from UTC timestamps.
