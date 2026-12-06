import { z } from 'zod';
import { currencyCode, decimalString, isoDate } from './primitives.js';
import { contracts } from './registry.js';

/** Payments ledger contracts (IMP-21/22; SRS-005 §10 SR-08; BSD-006 §12). */
export const PAYMENT_METHODS = ['BANK', 'UPI', 'CASH', 'CHEQUE', 'CARD', 'WIRE', 'OTHER'] as const;
/** Methods whose payments carry a bank/UPI/cheque/card reference (SRS: required where supported). */
export const METHODS_WITH_REFERENCE: readonly string[] = ['BANK', 'UPI', 'CHEQUE', 'CARD', 'WIRE'];

const amount = decimalString({ scale: 6, positive: true });

export const AllocationInput = z
  .strictObject({ invoiceId: z.uuid(), amount })
  .register(contracts, { id: 'AllocationInput' });

export const PaymentInput = z
  .strictObject({
    clientId: z.uuid(),
    amount,
    currency: currencyCode,
    paymentDate: isoDate,
    method: z.enum(PAYMENT_METHODS),
    methodDetail: z.string().trim().max(100).optional(),
    reference: z.string().trim().max(100).optional(),
    reportingRateId: z.uuid().optional(),
    allocations: z.array(AllocationInput).max(200).default([]),
  })
  .superRefine((v, ctx) => {
    if (METHODS_WITH_REFERENCE.includes(v.method) && (v.reference ?? '') === '')
      ctx.addIssue({
        code: 'custom',
        path: ['reference'],
        message: 'Enter the transaction, UTR or cheque reference',
      });
    if (v.method === 'OTHER' && (v.methodDetail ?? '').length < 3)
      ctx.addIssue({ code: 'custom', path: ['methodDetail'], message: 'Describe how it was paid' });
    const seen = new Set<string>();
    v.allocations.forEach((a, i) => {
      if (seen.has(a.invoiceId))
        ctx.addIssue({
          code: 'custom',
          path: ['allocations', i, 'invoiceId'],
          message: 'This invoice appears twice',
        });
      seen.add(a.invoiceId);
    });
  })
  .register(contracts, { id: 'PaymentInput' });

export const AllocateInput = z
  .strictObject({ allocations: z.array(AllocationInput).min(1).max(200) })
  .register(contracts, { id: 'AllocateInput' });

export const ReversePaymentInput = z
  .strictObject({ reason: z.string().trim().min(3).max(500), effectiveDate: isoDate.optional() })
  .register(contracts, { id: 'ReversePaymentInput' });

export const Payment = z
  .strictObject({
    id: z.uuid(),
    client: z.strictObject({ id: z.uuid(), name: z.string() }),
    amount: z.string(),
    currency: z.string(),
    paymentDate: z.string(),
    method: z.enum(PAYMENT_METHODS),
    methodDetail: z.string().nullable(),
    reference: z.string().nullable(),
    allocated: z.string(),
    /** Unapplied amount (excess stays as client credit until allocated). */
    available: z.string(),
    reversed: z.boolean(),
    reversal: z
      .strictObject({ effectiveDate: z.string(), reason: z.string(), actor: z.string() })
      .nullable(),
    recordedBy: z.string(),
    createdAt: z.iso.datetime(),
    allocations: z.array(
      z.strictObject({
        id: z.uuid(),
        invoiceId: z.uuid(),
        invoiceNumber: z.string().nullable(),
        kind: z.enum(['APPLY', 'DEALLOCATE']),
        amount: z.string(),
        effectiveDate: z.string(),
      }),
    ),
    possibleDuplicates: z.array(
      z.strictObject({ id: z.uuid(), paymentDate: z.string(), amount: z.string() }),
    ),
  })
  .register(contracts, { id: 'Payment' });

export const PaymentSummary = z
  .strictObject({
    id: z.uuid(),
    clientName: z.string(),
    amount: z.string(),
    currency: z.string(),
    paymentDate: z.string(),
    method: z.enum(PAYMENT_METHODS),
    reference: z.string().nullable(),
    available: z.string(),
    reversed: z.boolean(),
  })
  .register(contracts, { id: 'PaymentSummary' });

export const PaymentQuery = z
  .strictObject({
    clientId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'PaymentQuery' });

/** Collection state derived from the ledger (SRS §10), separate from the lifecycle. */
export const COLLECTION_STATES = ['UNPAID', 'PARTIALLY_PAID', 'PAID', 'NOT_APPLICABLE'] as const;

/** Dashboard figures (IMP-23; SR-09): one row per currency, never mixed. */
export const Dashboard = z
  .strictObject({
    financialYear: z.string(),
    asOf: z.string(),
    currencies: z.array(
      z.strictObject({
        currency: z.string(),
        billed: z.string(),
        collected: z.string(),
        outstanding: z.string(),
        overdue: z.string(),
        overdueCount: z.int(),
      }),
    ),
    work: z.strictObject({
      drafts: z.int(),
      awaitingApproval: z.int(),
      readyToIssue: z.int(),
      pdfFailed: z.int(),
    }),
    recent: z.array(
      z.strictObject({
        id: z.uuid(),
        number: z.string().nullable(),
        clientName: z.string().nullable(),
        state: z.string(),
        currency: z.string().nullable(),
        total: z.string().nullable(),
        updatedAt: z.iso.datetime(),
      }),
    ),
  })
  .register(contracts, { id: 'Dashboard' });

/** Receipts (IMP-27; SR-15.1): one numbered original per payment; status derived. */
export const ReceiptInput = z
  .strictObject({ registrationId: z.uuid() })
  .register(contracts, { id: 'ReceiptInput' });

export const Receipt = z
  .strictObject({
    id: z.uuid(),
    paymentId: z.uuid(),
    number: z.string(),
    issueDate: z.string(),
    /** VALID, or REVERSED once the payment is reversed (the original is kept). */
    status: z.enum(['VALID', 'REVERSED']),
    amount: z.string(),
    currency: z.string(),
    clientName: z.string(),
    allocations: z.array(
      z.strictObject({ invoiceNumber: z.string().nullable(), amount: z.string() }),
    ),
    unapplied: z.string(),
    issuedBy: z.string(),
    createdAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Receipt' });

/** Bank settlement versions (IMP-27; SR-15.2): fees never reduce the principal. */
export const SETTLEMENT_STATUSES = [
  'UNRECONCILED',
  'RECONCILED',
  'DISCREPANCY',
  'INVALIDATED',
] as const;

const money0 = decimalString({ scale: 6 });

export const SettlementInput = z
  .strictObject({
    expectedVersion: z.int().min(0),
    status: z.enum(['UNRECONCILED', 'RECONCILED', 'DISCREPANCY']),
    settlementDate: isoDate.optional(),
    currency: currencyCode.optional(),
    gross: money0.optional(),
    fee: money0.optional(),
    rateId: z.uuid().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === 'RECONCILED')
      for (const k of ['settlementDate', 'gross', 'fee'] as const)
        if (v[k] === undefined)
          ctx.addIssue({ code: 'custom', path: [k], message: 'Required to reconcile' });
    if (v.status === 'DISCREPANCY' && (v.reason ?? '').length < 3)
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Explain the discrepancy' });
  })
  .register(contracts, { id: 'SettlementInput' });

export const Settlement = z
  .strictObject({
    version: z.int(),
    status: z.enum(SETTLEMENT_STATUSES),
    settlementDate: z.string().nullable(),
    currency: z.string().nullable(),
    gross: z.string().nullable(),
    fee: z.string().nullable(),
    net: z.string().nullable(),
    rate: z.string().nullable(),
    reason: z.string().nullable(),
    actor: z.string(),
    createdAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Settlement' });
