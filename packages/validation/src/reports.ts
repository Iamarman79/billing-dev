import { z } from 'zod';
import { currencyCode, isoDate } from './primitives.js';
import { contracts } from './registry.js';

/**
 * M05b reports and exports (IMP-34; SRS-005 SR-16.1–2; BSD-006 §25 "As-of reporting model";
 * AT-20/22/24). Every report is a table computed from the ledger for ONE cutoff: rows,
 * per-currency totals and the export file all come from the same query, so an export
 * always equals the report on screen. Amounts are decimal strings in the row's own
 * currency; mixed currencies are never summed.
 */
export const REPORT_TYPES = [
  'aging',
  'billing-summary',
  'tax-summary',
  'client-statement',
  'service-analysis',
  'currency-analysis',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/** Proposed SRS-005 §13 buckets (due today counts as not due); finance must approve. */
export const AGING_BUCKETS = ['NOT_DUE', 'D1_30', 'D31_60', 'D61_90', 'D90_PLUS'] as const;

export const EXPORT_FORMATS = ['csv', 'xlsx'] as const;

/** Rows shown on screen; totals always cover every row. */
export const REPORT_VIEW_ROWS = 500;
/** Exports beyond this ask for narrower filters instead of timing out. */
export const REPORT_EXPORT_MAX_ROWS = 50_000;

export const ReportQuery = z
  .strictObject({
    /** Cutoff for balances (aging); end of period otherwise. Default: today (company timezone). */
    asOf: isoDate.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    clientId: z.uuid().optional(),
    currency: currencyCode.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.from !== undefined && v.to !== undefined && v.from > v.to)
      ctx.addIssue({ code: 'custom', path: ['from'], message: 'Start must be on or before end' });
  })
  .register(contracts, { id: 'ReportQuery' });

export const ReportExportInput = z
  .strictObject({
    format: z.enum(EXPORT_FORMATS),
    asOf: isoDate.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    clientId: z.uuid().optional(),
    currency: currencyCode.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.from !== undefined && v.to !== undefined && v.from > v.to)
      ctx.addIssue({ code: 'custom', path: ['from'], message: 'Start must be on or before end' });
  })
  .register(contracts, { id: 'ReportExportInput' });

export const ReportColumn = z
  .strictObject({
    key: z.string(),
    label: z.string(),
    type: z.enum(['text', 'date', 'money', 'number', 'percent']),
  })
  .register(contracts, { id: 'ReportColumn' });

const cell = z.string().nullable();

export const Report = z
  .strictObject({
    type: z.enum(REPORT_TYPES),
    title: z.string(),
    /** The single cutoff every figure uses. */
    asOf: isoDate,
    from: isoDate.nullable(),
    to: isoDate.nullable(),
    clientId: z.uuid().nullable(),
    currency: currencyCode.nullable(),
    columns: z.array(ReportColumn),
    rows: z.array(z.record(z.string(), cell)),
    /** Drill-down: `ids[i]` is the record behind `rows[i]` (invoice or client), if any. */
    links: z
      .strictObject({ kind: z.enum(['invoice', 'client']), ids: z.array(z.uuid().nullable()) })
      .nullable(),
    /** All rows matched; `rows` holds at most REPORT_VIEW_ROWS of them. */
    rowCount: z.int().min(0),
    truncated: z.boolean(),
    /** One row per currency; same column keys as `rows`. */
    totals: z.array(z.record(z.string(), cell)),
    /** Definitions shown under the report (e.g. proposed buckets awaiting approval). */
    notes: z.array(z.string()),
    generatedAt: z.iso.datetime(),
  })
  .register(contracts, { id: 'Report' });
