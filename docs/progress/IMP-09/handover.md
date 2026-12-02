# IMP-09: Handover

- **Invoice drafts (IMP-14):** load the client with `selectableClient(id)` (refuses
  archived) and snapshot name, tax details and address on the invoice; never join live
  client rows when rendering an issued invoice.
- **Services:** copy `defaultPrice` (a decimal string) into the line. Never convert it
  to a float.
- **Paging:** reuse the signed, filter-bound cursor pattern in `directory/routes.ts`.
