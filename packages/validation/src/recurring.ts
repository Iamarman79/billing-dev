import { z } from 'zod';
import { INVOICE_MODES, InvoiceLineInput } from './invoices.js';
import { currencyCode, isoDate } from './primitives.js';
import { contracts } from './registry.js';

/**
 * Recurring schedule contracts (IMP-31/32; SRS-005 SR-13.1–2; BSD-006 TX-04; AT-19).
 * A schedule only ever creates DRAFT invoices; it never issues one.
 */
export const RECURRING_STATES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED'] as const;
export const RECURRING_UNITS = ['DAY', 'WEEK', 'MONTH', 'YEAR'] as const;
export const OCCURRENCE_STATUSES = [
  'PENDING',
  'DRAFT_CREATED',
  'FAILED',
  'REVIEW',
  'SKIPPED',
] as const;

const scheduleFields = {
  name: z.string().trim().min(1, 'Name the schedule').max(200),
  clientId: z.uuid(),
  registrationId: z.uuid(),
  intervalUnit: z.enum(RECURRING_UNITS),
  intervalCount: z.int().min(1, 'At least 1').max(366),
  /** Day of month 1–31 for monthly/yearly schedules; short months use their last day. */
  anchorDay: z.int().min(1).max(31).optional(),
  timezone: z.string().trim().min(1).max(64).default('Asia/Kolkata'),
  startDate: isoDate,
  endDate: isoDate.optional(),
  currency: currencyCode,
  mode: z.enum(INVOICE_MODES).optional(),
  placeOfSupply: z
    .string()
    .trim()
    .regex(/^([0-9]{2}|OUTSIDE_INDIA)$/, 'Use a 2-digit GST state code or OUTSIDE_INDIA')
    .optional(),
  termsDays: z.int().min(0).max(365).default(30),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(InvoiceLineInput).min(1, 'Add at least one line').max(200),
};
const checks = (
  v: {
    intervalUnit: string;
    anchorDay?: number | undefined;
    startDate: string;
    endDate?: string | undefined;
  },
  ctx: z.RefinementCtx,
) => {
  if (v.endDate !== undefined && v.endDate < v.startDate)
    ctx.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: 'The end date cannot be before the start',
    });
  if (v.anchorDay !== undefined && v.intervalUnit !== 'MONTH' && v.intervalUnit !== 'YEAR')
    ctx.addIssue({
      code: 'custom',
      path: ['anchorDay'],
      message: 'A day of the month only applies to monthly or yearly schedules',
    });
};

export const RecurringInput = z
  .strictObject(scheduleFields)
  .superRefine(checks)
  .register(contracts, { id: 'RecurringInput' });

/** Editing is allowed while the schedule is a draft or paused. */
export const RecurringUpdate = z
  .strictObject({ ...scheduleFields, expectedRevision: z.int().min(1) })
  .superRefine(checks)
  .register(contracts, { id: 'RecurringUpdate' });

export const RecurringCommand = z
  .strictObject({ expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'RecurringCommand' });

export const OccurrenceResolve = z
  .strictObject({ reason: z.string().trim().min(3).max(500) })
  .register(contracts, { id: 'OccurrenceResolve' });

export const Occurrence = z
  .strictObject({
    id: z.uuid(),
    scheduledDate: z.string(),
    scheduleRevision: z.int(),
    status: z.enum(OCCURRENCE_STATUSES),
    attempts: z.int(),
    errorCode: z.string().nullable(),
    errorSummary: z.string().nullable(),
    invoiceId: z.uuid().nullable(),
    invoiceState: z.string().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Occurrence' });

export const Recurring = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    client: z.strictObject({ id: z.uuid(), name: z.string() }),
    registrationId: z.uuid(),
    state: z.enum(RECURRING_STATES),
    revision: z.int(),
    intervalUnit: z.enum(RECURRING_UNITS),
    intervalCount: z.int(),
    anchorDay: z.int().nullable(),
    timezone: z.string(),
    startDate: z.string(),
    endDate: z.string().nullable(),
    nextRunDate: z.string().nullable(),
    /** The next few dates (after month-end adjustment), for checking the cadence. */
    upcoming: z.array(z.string()),
    currency: z.string(),
    mode: z.string().nullable(),
    placeOfSupply: z.string().nullable(),
    termsDays: z.int(),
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
    occurrences: z.array(Occurrence),
    createdBy: z.string(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Recurring' });

export const RecurringSummary = z
  .strictObject({
    id: z.uuid(),
    name: z.string(),
    clientName: z.string(),
    state: z.enum(RECURRING_STATES),
    revision: z.int(),
    intervalUnit: z.enum(RECURRING_UNITS),
    intervalCount: z.int(),
    timezone: z.string(),
    nextRunDate: z.string().nullable(),
    currency: z.string(),
    /** Occurrences needing finance attention (FAILED or REVIEW). */
    attention: z.int(),
    updatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'RecurringSummary' });

export const RecurringQuery = z
  .strictObject({
    state: z.enum(RECURRING_STATES).optional(),
    clientId: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'RecurringQuery' });

/** Result of a generation run: what happened to each due occurrence. */
export const RecurringRunResult = z
  .strictObject({
    runDate: z.string(),
    created: z.int(),
    review: z.int(),
    failed: z.int(),
    skipped: z.int(),
  })
  .register(contracts, { id: 'RecurringRunResult' });
