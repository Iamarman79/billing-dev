import { z } from 'zod';
import { decimalString } from './primitives.js';
import { contracts } from './registry.js';

/**
 * Credit note contracts (IMP-26/27; SRS-005 SR-12.1–2; BSD-006 TX-03). A credit note
 * reduces lines of one issued invoice, by quantity or by taxable value; tax is credited
 * pro rata from the original components.
 */
export const CREDIT_NOTE_STATES = [
  'DRAFT',
  'APPROVED',
  'STATUTORY_PENDING',
  'ISSUED',
  'CANCELLED',
] as const;

const positive = decimalString({ scale: 6, positive: true });
const reason = z.string().trim().min(3, 'Give a reason of at least 3 characters').max(500);

export const CreditLineInput = z
  .strictObject({
    invoiceItemId: z.uuid(),
    quantity: positive.optional(),
    taxable: positive.optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.quantity === undefined) === (v.taxable === undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['quantity'],
        message: 'Credit either a quantity or a value, not both',
      });
  })
  .register(contracts, { id: 'CreditLineInput' });

const lines = z
  .array(CreditLineInput)
  .min(1, 'Credit at least one line')
  .max(200)
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.forEach((l, i) => {
      if (seen.has(l.invoiceItemId))
        ctx.addIssue({
          code: 'custom',
          path: [i, 'invoiceItemId'],
          message: 'This line appears twice',
        });
      seen.add(l.invoiceItemId);
    });
  });

export const CreditNoteInput = z
  .strictObject({ invoiceId: z.uuid(), reason, lines })
  .register(contracts, { id: 'CreditNoteInput' });

export const CreditNoteUpdate = z
  .strictObject({
    expectedRevision: z.int().min(1),
    reason: reason.optional(),
    lines: lines.optional(),
  })
  .register(contracts, { id: 'CreditNoteUpdate' });

export const CreditNoteCommand = z
  .strictObject({ expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'CreditNoteCommand' });

const person = z.strictObject({ id: z.uuid(), name: z.string() });

export const CreditNote = z
  .strictObject({
    id: z.uuid(),
    invoice: z.strictObject({ id: z.uuid(), number: z.string().nullable() }),
    client: z.strictObject({ id: z.uuid(), name: z.string() }),
    currency: z.string(),
    state: z.enum(CREDIT_NOTE_STATES),
    revision: z.int(),
    reason: z.string(),
    number: z.string().nullable(),
    issueDate: z.string().nullable(),
    taxable: z.string(),
    taxTotal: z.string(),
    total: z.string(),
    /** Applied to the original invoice. */
    applied: z.string(),
    /** Issued credit not applied (the invoice had less outstanding): client credit. */
    unapplied: z.string(),
    createdBy: person,
    approvedBy: person.nullable(),
    issuedAt: z.iso.datetime().nullable(),
    lines: z.array(
      z.strictObject({
        id: z.uuid(),
        invoiceItemId: z.uuid(),
        position: z.int(),
        description: z.string().nullable(),
        quantity: z.string().nullable(),
        taxable: z.string(),
        taxTotal: z.string(),
        total: z.string(),
        taxes: z.array(z.strictObject({ code: z.string(), rate: z.string(), amount: z.string() })),
      }),
    ),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'CreditNote' });

export const CreditNoteSummary = z
  .strictObject({
    id: z.uuid(),
    number: z.string().nullable(),
    invoiceId: z.uuid(),
    invoiceNumber: z.string().nullable(),
    clientName: z.string(),
    currency: z.string(),
    state: z.enum(CREDIT_NOTE_STATES),
    total: z.string(),
    unapplied: z.string(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'CreditNoteSummary' });

export const CreditNoteQuery = z
  .strictObject({
    invoiceId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'CreditNoteQuery' });

/** What can still be credited on each line of an issued invoice. */
export const Creditable = z
  .strictObject({
    invoiceId: z.uuid(),
    currency: z.string(),
    lines: z.array(
      z.strictObject({
        invoiceItemId: z.uuid(),
        position: z.int(),
        description: z.string().nullable(),
        quantity: z.string().nullable(),
        taxable: z.string(),
        remainingQuantity: z.string().nullable(),
        remainingTaxable: z.string(),
        taxes: z.array(
          z.strictObject({
            code: z.string(),
            rate: z.string(),
            amount: z.string(),
            remaining: z.string(),
          }),
        ),
      }),
    ),
  })
  .register(contracts, { id: 'Creditable' });
