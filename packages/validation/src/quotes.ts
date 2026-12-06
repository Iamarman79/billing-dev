import { z } from 'zod';
import { INVOICE_MODES, InvoiceLineInput, InvoiceTotals } from './invoices.js';
import { currencyCode, isoDate } from './primitives.js';
import { contracts } from './registry.js';

/**
 * Quotation contracts (IMP-28/29; SRS-005 SR-11.1–2; BSD-006 TX-04). Lines use the invoice
 * line shape so a converted draft carries them unchanged; tax is "assumed" on the quote
 * and recalculated when the invoice is issued.
 */
export const QUOTE_STATES = [
  'DRAFT',
  'SHARED',
  'ACCEPTED',
  'CONVERTED',
  'DECLINED',
  'EXPIRED',
] as const;

const quoteFields = {
  clientId: z.uuid(),
  registrationId: z.uuid(),
  quoteDate: isoDate,
  validUntil: isoDate,
  currency: currencyCode,
  mode: z.enum(INVOICE_MODES).optional(),
  placeOfSupply: z
    .string()
    .trim()
    .regex(/^([0-9]{2}|OUTSIDE_INDIA)$/, 'Use a 2-digit GST state code or OUTSIDE_INDIA')
    .optional(),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(InvoiceLineInput).min(1, 'Add at least one line').max(200),
};
const datesInOrder = (v: { quoteDate: string; validUntil: string }, ctx: z.RefinementCtx) => {
  if (v.validUntil < v.quoteDate)
    ctx.addIssue({
      code: 'custom',
      path: ['validUntil'],
      message: 'Valid until cannot be before the quote date',
    });
};

export const QuoteInput = z
  .strictObject(quoteFields)
  .superRefine(datesInOrder)
  .register(contracts, { id: 'QuoteInput' });

/** Saving a shared/accepted/declined quote starts a new revision (acceptance is void). */
export const QuoteUpdate = z
  .strictObject({ ...quoteFields, expectedRevision: z.int().min(1) })
  .superRefine(datesInOrder)
  .register(contracts, { id: 'QuoteUpdate' });

export const QuoteCommand = z
  .strictObject({ expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'QuoteCommand' });

export const QuoteAcceptInput = z
  .strictObject({
    /** The exact revision the client accepted. */
    revision: z.int().min(1),
    acceptedOn: isoDate,
    /** Where the acceptance is recorded: signed PO number, email reference… */
    reference: z
      .string()
      .trim()
      .min(3, 'Say how the client accepted (e.g. PO or email reference)')
      .max(200),
    evidenceId: z.uuid().optional(),
  })
  .register(contracts, { id: 'QuoteAcceptInput' });

export const QuoteDeclineInput = z
  .strictObject({ expectedRevision: z.int().min(1), reason: z.string().trim().min(3).max(500) })
  .register(contracts, { id: 'QuoteDeclineInput' });

export const Quote = z
  .strictObject({
    id: z.uuid(),
    number: z.string().nullable(),
    client: z.strictObject({ id: z.uuid(), name: z.string() }),
    /** EXPIRED is reported when a shared or accepted quote is past its validity. */
    state: z.enum(QUOTE_STATES),
    revision: z.int(),
    registrationId: z.uuid(),
    quoteDate: z.string(),
    validUntil: z.string(),
    currency: z.string(),
    mode: z.string().nullable(),
    placeOfSupply: z.string().nullable(),
    notes: z.string().nullable(),
    lines: z.array(
      z.strictObject({
        position: z.int(),
        serviceId: z.uuid().nullable(),
        description: z.string().nullable(),
        sacHsn: z.string().nullable(),
        unit: z.string().nullable(),
        quantity: z.string(),
        unitPrice: z.string(),
        discount: z
          .strictObject({ kind: z.enum(['PERCENT', 'AMOUNT']), value: z.string() })
          .nullable(),
        taxProfileId: z.uuid().nullable(),
      }),
    ),
    /** Assumed totals (recalculated on the invoice at issue). */
    totals: InvoiceTotals.nullable(),
    sharedAt: z.iso.datetime().nullable(),
    acceptance: z
      .strictObject({
        revision: z.int(),
        acceptedOn: z.string(),
        reference: z.string(),
        recordedBy: z.string(),
      })
      .nullable(),
    declinedReason: z.string().nullable(),
    invoiceId: z.uuid().nullable(),
    versions: z.array(
      z.strictObject({
        revision: z.int(),
        quoteDate: z.string(),
        validUntil: z.string(),
        sharedAt: z.iso.datetime().nullable(),
        total: z.string().nullable(),
      }),
    ),
    createdBy: z.string(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Quote' });

export const QuoteSummary = z
  .strictObject({
    id: z.uuid(),
    number: z.string().nullable(),
    clientName: z.string(),
    state: z.enum(QUOTE_STATES),
    revision: z.int(),
    quoteDate: z.string(),
    validUntil: z.string(),
    currency: z.string(),
    total: z.string().nullable(),
    invoiceId: z.uuid().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'QuoteSummary' });

export const QuoteQuery = z
  .strictObject({
    clientId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'QuoteQuery' });
