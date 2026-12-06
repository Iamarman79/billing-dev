# IMP-16: Handover

- The official number is joined from `document_numbers`; never copy it onto other rows.
- Later document types (credit notes, receipts) add their owner column to
  `document_numbers` and widen the `num_nonnulls` check.
- Snapshots are the only source for PDFs, reports and corrections of issued invoices.
