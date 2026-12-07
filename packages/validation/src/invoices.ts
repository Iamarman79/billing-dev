import { z } from 'zod';
import { UNIT_CODE } from './directory.js';
import { currencyCode, decimalString, isoDate } from './primitives.js';
import { contracts } from './registry.js';

/**
 * Invoice draft contracts (IMP-14; SRS-005 §05 SR-04.1–3; BSD-006 §09–10). Drafts may be
 * incomplete: every header field is optional and a save replaces the whole draft (absent
 * means empty). Money and quantities are decimal strings; totals come from the server.
 */
export const INVOICE_MODES = ['GST', 'NON_GST', 'INTERNATIONAL'] as const;
export const INVOICE_STATES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'STATUTORY_PENDING',
  'ISSUED',
  'CANCELLED',
  'DISCARDED',
] as const;
/** SRS-005 §05: 1–200 lines at submit (proposed); drafts are capped at the same size. */
export const MAX_INVOICE_LINES = 200;

const money = decimalString({ scale: 6 });
export const Discount = z
  .strictObject({ kind: z.enum(['PERCENT', 'AMOUNT']), value: money })
  .register(contracts, { id: 'Discount' });

export const InvoiceLineInput = z
  .strictObject({
    /** Stable line id; omit for a new line (the server assigns one). */
    id: z.uuid().optional(),
    serviceId: z.uuid().optional(),
    description: z.string().trim().max(500).optional(),
    sacHsn: z
      .string()
      .trim()
      .regex(/^[0-9]{4,8}$/, 'SAC/HSN is 4–8 digits')
      .optional(),
    unit: UNIT_CODE.optional(),
    quantity: money.optional(),
    unitPrice: money.optional(),
    discount: Discount.optional(),
    taxProfileId: z.uuid().optional(),
  })
  .register(contracts, { id: 'InvoiceLineInput' });

const draftFields = {
  clientId: z.uuid().optional(),
  registrationId: z.uuid().optional(),
  mode: z.enum(INVOICE_MODES).optional(),
  currency: currencyCode.optional(),
  issueDate: isoDate.optional(),
  dueDate: isoDate.optional(),
  /** GST state code (e.g. 27) or OUTSIDE_INDIA for exports. */
  placeOfSupply: z
    .string()
    .trim()
    .regex(/^([0-9]{2}|OUTSIDE_INDIA)$/, 'Use a 2-digit GST state code or OUTSIDE_INDIA')
    .optional(),
  reverseCharge: z.boolean().optional(),
  reference: z.string().trim().max(100).optional(),
  notes: z.string().trim().max(2000).optional(),
  documentDiscount: Discount.optional(),
  bankAccountId: z.uuid().optional(),
  exportAuthorizationId: z.uuid().optional(),
  reportingRateId: z.uuid().optional(),
  statutoryRateId: z.uuid().optional(),
  exportEligibility: z
    .record(z.string().max(64), z.union([z.string().max(500), z.boolean()]))
    .optional(),
  declaration: z.string().trim().max(2000).optional(),
  lines: z.array(InvoiceLineInput).max(MAX_INVOICE_LINES).default([]),
};

const datesInOrder = (
  v: { issueDate?: string | undefined; dueDate?: string | undefined },
  ctx: z.RefinementCtx,
) => {
  if (v.issueDate !== undefined && v.dueDate !== undefined && v.dueDate < v.issueDate)
    ctx.addIssue({
      code: 'custom',
      path: ['dueDate'],
      message: 'The due date cannot be before the invoice date',
    });
};

export const InvoiceDraftInput = z
  .strictObject(draftFields)
  .superRefine(datesInOrder)
  .register(contracts, {
    id: 'InvoiceDraftInput',
    description: 'A whole draft; incomplete drafts are allowed.',
  });

export const InvoiceDraftUpdate = z
  .strictObject({ ...draftFields, expectedRevision: z.int().min(1) })
  .superRefine(datesInOrder)
  .register(contracts, {
    id: 'InvoiceDraftUpdate',
    description: 'Replaces the whole draft (autosave).',
  });

const amount = z.string();
export const InvoiceTotals = z
  .strictObject({
    gross: amount,
    lineDiscount: amount,
    documentDiscount: amount,
    taxable: amount,
    taxTotal: amount,
    rounding: amount,
    total: amount,
    taxBreakdown: z.array(z.strictObject({ code: z.string(), rate: z.string(), amount })),
  })
  .register(contracts, { id: 'InvoiceTotals' });

const FieldIssue = z.strictObject({ path: z.string(), code: z.string(), message: z.string() });

export const InvoiceLine = z
  .strictObject({
    id: z.uuid(),
    position: z.int(),
    serviceId: z.uuid().nullable(),
    description: z.string().nullable(),
    sacHsn: z.string().nullable(),
    unit: z.string().nullable(),
    quantity: z.string().nullable(),
    unitPrice: z.string().nullable(),
    discount: Discount.nullable(),
    taxProfileId: z.uuid().nullable(),
    gross: amount.nullable(),
    lineDiscount: amount.nullable(),
    allocatedDiscount: amount.nullable(),
    taxable: amount.nullable(),
    taxTotal: amount.nullable(),
    lineTotal: amount.nullable(),
    taxes: z.array(
      z.strictObject({ code: z.string(), rate: z.string(), taxableBase: amount, amount }),
    ),
  })
  .register(contracts, { id: 'InvoiceLine' });

const calculationFields = {
  totals: InvoiceTotals.nullable(),
  calculation: z.strictObject({ version: z.string(), roundingPolicy: z.string() }).nullable(),
  documentType: z.enum(['TAX_INVOICE', 'BILL_OF_SUPPLY', 'INVOICE', 'EXPORT_INVOICE']).nullable(),
  supplyType: z.enum(['INTRA_STATE', 'INTER_STATE', 'EXPORT', 'NOT_APPLICABLE']).nullable(),
  /** What still blocks submission (informational while editing; enforced at submit). */
  issues: z.array(FieldIssue),
};

export const InvoiceDraft = z
  .strictObject({
    id: z.uuid(),
    state: z.enum(INVOICE_STATES),
    revision: z.int(),
    client: z.strictObject({ id: z.uuid(), name: z.string(), archived: z.boolean() }).nullable(),
    registrationId: z.uuid().nullable(),
    companyVersionId: z.uuid().nullable(),
    mode: z.enum(INVOICE_MODES).nullable(),
    currency: z.string().nullable(),
    issueDate: z.string().nullable(),
    dueDate: z.string().nullable(),
    placeOfSupply: z.string().nullable(),
    reverseCharge: z.boolean().nullable(),
    reference: z.string().nullable(),
    notes: z.string().nullable(),
    documentDiscount: Discount.nullable(),
    bankAccountId: z.uuid().nullable(),
    exportAuthorizationId: z.uuid().nullable(),
    reportingRateId: z.uuid().nullable(),
    statutoryRateId: z.uuid().nullable(),
    exportEligibility: z.record(z.string(), z.union([z.string(), z.boolean()])).nullable(),
    declaration: z.string().nullable(),
    createdBy: z.uuid(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    /** Official number from the registry (IMP-17); null until issued. */
    number: z.string().nullable(),
    /** Ledger balance for issued invoices (IMP-21): paid so far and still due. */
    paid: z.string().nullable(),
    balance: z.string().nullable(),
    collection: z.enum(['UNPAID', 'PARTIALLY_PAID', 'PAID', 'NOT_APPLICABLE']),
    overdue: z.boolean(),
    issuedAt: z.iso.datetime().nullable(),
    cancelledAt: z.iso.datetime().nullable(),
    /** Who submitted the current revision (maker-checker: they may not approve it). */
    submittedBy: z.strictObject({ id: z.uuid(), name: z.string() }).nullable(),
    history: z.array(
      z.strictObject({
        at: z.iso.datetime(),
        fromState: z.enum(INVOICE_STATES).nullable(),
        toState: z.enum(INVOICE_STATES),
        revision: z.int(),
        actor: z.string().nullable(),
        reason: z.string().nullable(),
      }),
    ),
    /** PDF document state; never changes the invoice lifecycle (SR-07). */
    pdf: z
      .strictObject({
        documentId: z.uuid(),
        generation: z.int(),
        status: z.enum(['NOT_REQUESTED', 'QUEUED', 'PROCESSING', 'READY', 'FAILED']),
      })
      .nullable(),
    /** Statutory (IRP) registration state, when e-invoicing applies. */
    registration: z
      .strictObject({
        status: z.enum(['PENDING', 'SUBMITTED', 'REGISTERED', 'REJECTED', 'UNKNOWN', 'CANCELLED']),
        irn: z.string().nullable(),
        acknowledgementNo: z.string().nullable(),
      })
      .nullable(),
    lines: z.array(InvoiceLine),
    ...calculationFields,
  })
  .register(contracts, { id: 'InvoiceDraft' });

/** Lifecycle commands bind the revision the person saw (SR-06.1). */
export const InvoiceAction = z
  .strictObject({ expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'InvoiceAction' });
export const InvoiceReasonAction = z
  .strictObject({ expectedRevision: z.int().min(1), reason: z.string().trim().min(3).max(500) })
  .register(contracts, {
    id: 'InvoiceReasonAction',
    description: 'Return, reopen and cancel need a reason.',
  });

export const InvoicePreview = z
  .strictObject({
    lines: z.array(
      z.strictObject({
        index: z.int(),
        gross: amount,
        lineDiscount: amount,
        allocatedDiscount: amount,
        taxable: amount,
        taxTotal: amount,
        lineTotal: amount,
      }),
    ),
    ...calculationFields,
  })
  .register(contracts, {
    id: 'InvoicePreview',
    description: 'Server calculation of unsaved content; nothing is stored.',
  });

export const InvoiceSummary = z
  .strictObject({
    id: z.uuid(),
    state: z.enum(INVOICE_STATES),
    revision: z.int(),
    /** Official number once issued (registry), else null. */
    number: z.string().nullable(),
    clientName: z.string().nullable(),
    currency: z.string().nullable(),
    issueDate: z.string().nullable(),
    dueDate: z.string().nullable(),
    total: amount.nullable(),
    balance: amount.nullable(),
    collection: z.enum(['UNPAID', 'PARTIALLY_PAID', 'PAID', 'NOT_APPLICABLE']),
    overdue: z.boolean(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'InvoiceSummary' });

export const InvoiceQuery = z
  .strictObject({
    state: z.enum(INVOICE_STATES).optional(),
    clientId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'InvoiceQuery' });

export const SubmitCheck = z
  .strictObject({
    ready: z.literal(true),
    documentType: z.enum(['TAX_INVOICE', 'BILL_OF_SUPPLY', 'INVOICE', 'EXPORT_INVOICE']),
    supplyType: z.enum(['INTRA_STATE', 'INTER_STATE', 'EXPORT', 'NOT_APPLICABLE']),
    totals: InvoiceTotals,
  })
  .register(contracts, { id: 'SubmitCheck', description: 'The draft passes submit validation.' });

/** Background job status for review (IMP-18; BSD-006 §16). Payloads hold resource IDs only. */
export const JOB_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'REVIEW'] as const;
export const Job = z
  .strictObject({
    id: z.uuid(),
    type: z.string(),
    status: z.enum(JOB_STATUSES),
    attempt: z.int(),
    maxAttempts: z.int(),
    runAfter: z.iso.datetime(),
    lastErrorCode: z.string().nullable(),
    lastErrorSummary: z.string().nullable(),
    invoiceId: z.uuid().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Job' });
export const JobQuery = z
  .strictObject({ status: z.enum(JOB_STATUSES).optional() })
  .register(contracts, { id: 'JobQuery' });

/** A generated PDF (IMP-19). Status never affects the invoice lifecycle (SR-07). */
export const InvoiceDocument = z
  .strictObject({
    id: z.uuid(),
    generation: z.int(),
    status: z.enum(['NOT_REQUESTED', 'QUEUED', 'PROCESSING', 'READY', 'FAILED']),
    sizeBytes: z.int().nullable(),
    errorCode: z.string().nullable(),
    createdAt: z.iso.datetime(),
    readyAt: z.iso.datetime().nullable(),
  })
  .register(contracts, { id: 'InvoiceDocument' });
export const DownloadLink = z
  .strictObject({ url: z.string(), expiresAt: z.iso.datetime() })
  .register(contracts, {
    id: 'DownloadLink',
    description: 'Signed for 5 minutes; no authorization header needed.',
  });

/** Approved, usable choices for the invoice editor (IMP-15); no secrets (accounts masked). */
export const InvoiceOptions = z
  .strictObject({
    registrations: z.array(
      z.strictObject({
        id: z.uuid(),
        label: z.string(),
        stateCode: z.string().nullable(),
        gstin: z.string().nullable(),
      }),
    ),
    taxRules: z.array(
      z.strictObject({
        id: z.uuid(),
        key: z.string(),
        version: z.int(),
        jurisdiction: z.string(),
        treatment: z.string(),
        summary: z.string(),
        effectiveFrom: z.string(),
        effectiveTo: z.string().nullable(),
      }),
    ),
    bankAccounts: z.array(
      z.strictObject({
        id: z.uuid(),
        label: z.string(),
        maskedAccount: z.string(),
        currency: z.string(),
      }),
    ),
    exportAuthorizations: z.array(
      z.strictObject({
        id: z.uuid(),
        registrationId: z.uuid(),
        kind: z.string(),
        reference: z.string(),
        validFrom: z.string(),
        validTo: z.string(),
      }),
    ),
    exchangeRates: z.array(
      z.strictObject({
        id: z.uuid(),
        fromCurrency: z.string(),
        toCurrency: z.string(),
        rate: z.string(),
        rateDate: z.string(),
        purpose: z.string(),
        source: z.string(),
      }),
    ),
  })
  .register(contracts, { id: 'InvoiceOptions' });
