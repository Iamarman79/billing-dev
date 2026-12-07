import { createHash } from 'node:crypto';
import type { Logger } from '@billing/shared';
import {
  REPORT_EXPORT_MAX_ROWS,
  REPORT_TYPES,
  REPORT_VIEW_ROWS,
  Report,
  ReportExportInput,
  ReportQuery,
  type ReportType,
  dataEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { audit } from '../lib/db.js';
import { localDate } from '../settings/repository.js';
import { type CellType, type Sheet, toCsv, toXlsx } from './export-files.js';

/**
 * M05b reports (IMP-34; SRS-005 SR-16.1–2 and §13 metric definitions; BSD-006 §25 "As-of
 * reporting model"; AT-20/22/24).
 *
 * One definition per report, used by both the screen and the export: rows, per-currency
 * totals and the row count are read in ONE repeatable-read, read-only transaction, with
 * ONE cutoff. Balances are rebuilt from effective-dated ledger entries (allocations,
 * credit applications, reversals, cancellation dates), never from stored running totals.
 * Mixed currencies are never summed, except frozen reporting equivalents in the
 * currency analysis (never a current spot rate).
 */
export interface ReportParams {
  readonly asOf: string;
  readonly from: string;
  readonly to: string;
  readonly clientId: string | null;
  readonly currency: string | null;
}
interface Column {
  readonly key: string;
  readonly label: string;
  readonly type: CellType;
}
interface Definition {
  readonly title: string;
  readonly period: boolean;
  readonly needsClient?: boolean;
  /** Cash and payment detail is only for roles that may read payments. */
  readonly needsPayments: boolean;
  /** Rows select `link_id`: the record a row drills into (never exported). */
  readonly link?: 'invoice' | 'client';
  readonly columns: readonly Column[];
  readonly notes: readonly string[];
  /** WITH-clause body (after `prm`) ending in a CTE named `base`. */
  readonly ctes: string;
  readonly rows: string;
  readonly totals: string;
}

// $1 as_of, $2 from, $3 to, $4 client, $5 currency: every query declares all five.
const PRM = `prm AS (SELECT $1::date AS as_of, $2::date AS d_from, $3::date AS d_to,
                            $4::uuid AS client, $5::varchar AS cur)`;

/** Issued (not statutory pending) by `d`, and not cancelled with effect on or before `d`. */
const issuedAsOf = (d: string) =>
  `i.issued_at IS NOT NULL AND i.issue_date <= ${d}
   AND NOT (i.state = 'CANCELLED' AND coalesce(i.cancellation_date, i.issue_date) <= ${d})`;
const scoped = (a: string) =>
  `(prm.client IS NULL OR ${a}.client_id = prm.client) AND (prm.cur IS NULL OR ${a}.currency = prm.cur)`;
const signed = (amount: string) =>
  `CASE a.kind WHEN 'APPLY' THEN a.${amount} ELSE -a.${amount} END`;
const m = (expr: string, mu = 'mu') => `round(${expr}, ${mu})::text`;

const AGING_BUCKET_SQL = `CASE WHEN days <= 0 THEN 'NOT_DUE' WHEN days <= 30 THEN 'D1_30'
  WHEN days <= 60 THEN 'D31_60' WHEN days <= 90 THEN 'D61_90' ELSE 'D90_PLUS' END`;
const BUCKETS = [
  ['not_due', 'NOT_DUE', 'Not due'],
  ['d1_30', 'D1_30', '1–30 days'],
  ['d31_60', 'D31_60', '31–60 days'],
  ['d61_90', 'D61_90', '61–90 days'],
  ['d90_plus', 'D90_PLUS', 'Over 90 days'],
] as const;

export const DEFINITIONS: Record<ReportType, Definition> = {
  aging: {
    title: 'Receivables aging',
    period: false,
    link: 'invoice',
    needsPayments: false,
    columns: [
      { key: 'number', label: 'Invoice', type: 'text' },
      { key: 'client', label: 'Client', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'issue_date', label: 'Issue date', type: 'date' },
      { key: 'due_date', label: 'Due date', type: 'date' },
      { key: 'total', label: 'Invoice total', type: 'money' },
      { key: 'paid', label: 'Paid', type: 'money' },
      { key: 'credited', label: 'Credited', type: 'money' },
      { key: 'balance', label: 'Outstanding', type: 'money' },
      { key: 'days_overdue', label: 'Days overdue', type: 'number' },
      ...BUCKETS.map(([key, , label]) => ({ key, label, type: 'money' as const })),
    ],
    notes: [
      'Outstanding = invoice total − payments allocated − credits applied, each by its effective date on or before the cutoff. Only positive balances are listed.',
      'Buckets compare the due date with the cutoff: not due (including due on the cutoff), 1–30, 31–60, 61–90, over 90 days. Proposed definition, awaiting finance approval.',
      'Invoices cancelled on or before the cutoff and invoices still awaiting statutory registration are excluded.',
    ],
    ctes: `
      base AS (
        SELECT i.id, dn.number, cl.name AS client, i.currency, cu.minor_units AS mu,
               i.issue_date, coalesce(i.due_date, i.issue_date) AS due_date, s.total,
               coalesce(pa.v, 0) AS paid, coalesce(ca.v, 0) AS credited,
               s.total - coalesce(pa.v, 0) - coalesce(ca.v, 0) AS balance,
               prm.as_of - coalesce(i.due_date, i.issue_date) AS days
          FROM prm
          CROSS JOIN billing.invoices i
          JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
          JOIN billing.clients cl ON cl.id = i.client_id
          JOIN billing.currencies cu ON cu.code = i.currency
          LEFT JOIN billing.document_numbers dn ON dn.invoice_id = i.id
          LEFT JOIN LATERAL (SELECT sum(${signed('invoice_amount')}) AS v FROM billing.payment_allocations a
                              WHERE a.invoice_id = i.id AND a.effective_date <= prm.as_of) pa ON true
          LEFT JOIN LATERAL (SELECT sum(${signed('amount')}) AS v FROM billing.credit_applications a
                              WHERE a.invoice_id = i.id AND a.effective_date <= prm.as_of) ca ON true
         WHERE ${issuedAsOf('prm.as_of')} AND ${scoped('i')}),
      aged AS (SELECT base.*, ${AGING_BUCKET_SQL} AS bucket FROM base WHERE balance > 0)`,
    rows: `SELECT id::text AS link_id, number, client, currency, issue_date::text, due_date::text, ${m('total')} AS total,
                  ${m('paid')} AS paid, ${m('credited')} AS credited, ${m('balance')} AS balance,
                  greatest(days, 0)::text AS days_overdue,
                  ${BUCKETS.map(([k, b]) => `CASE WHEN bucket = '${b}' THEN ${m('balance')} END AS ${k}`).join(', ')}
             FROM aged ORDER BY currency, client, due_date, number, id`,
    totals: `SELECT currency, ${m('sum(total)')} AS total, ${m('sum(paid)')} AS paid,
                    ${m('sum(credited)')} AS credited, ${m('sum(balance)')} AS balance,
                    ${BUCKETS.map(([k, b]) => `${m(`coalesce(sum(balance) FILTER (WHERE bucket = '${b}'), 0)`)} AS ${k}`).join(', ')}
               FROM aged GROUP BY currency, mu ORDER BY currency`,
  },

  'billing-summary': {
    title: 'Billed and collected',
    period: true,
    link: 'client',
    needsPayments: true,
    columns: [
      { key: 'client', label: 'Client', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'gross_billed', label: 'Gross billed', type: 'money' },
      { key: 'credit_notes', label: 'Credit notes', type: 'money' },
      { key: 'net_billed', label: 'Net billed', type: 'money' },
      { key: 'pre_tax_sales', label: 'Pre-tax sales', type: 'money' },
      { key: 'tax', label: 'Tax', type: 'money' },
      { key: 'cash_received', label: 'Cash received', type: 'money' },
      { key: 'reversals', label: 'Reversals', type: 'money' },
      { key: 'net_cash', label: 'Net cash collected', type: 'money' },
      { key: 'unapplied', label: 'Unapplied at period end', type: 'money' },
      { key: 'cohort_net_billed', label: 'Cohort net billed', type: 'money' },
      { key: 'cohort_collected', label: 'Cohort collected', type: 'money' },
      { key: 'collection_rate', label: 'Collection rate %', type: 'percent' },
    ],
    notes: [
      'Gross billed: issued invoice totals by issue date in the period, excluding invoices cancelled by the period end. Credit notes: issued credit notes by their issue date.',
      'Cash: payments by payment date, less reversals by their effective date. Shown separately from what was applied to invoices.',
      'Collection rate: payments applied by the period end to invoices issued in the period, divided by their net billed amount. N/A when nothing was billed. Proposed cohort definition, awaiting finance approval.',
    ],
    ctes: `
      inv AS (SELECT i.id, i.client_id, i.currency, s.total, s.taxable, s.tax_total
                FROM prm CROSS JOIN billing.invoices i JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
               WHERE ${issuedAsOf('prm.d_to')} AND i.issue_date >= prm.d_from AND ${scoped('i')}),
      cn AS (SELECT cn.client_id, cn.currency, cn.total, cn.taxable, cn.tax_total
               FROM prm CROSS JOIN billing.credit_notes cn
              WHERE cn.state = 'ISSUED' AND cn.issue_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('cn')}),
      pay AS (SELECT p.client_id, p.currency, p.amount FROM prm CROSS JOIN billing.payments p
               WHERE p.payment_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('p')}),
      rev AS (SELECT p.client_id, p.currency, r.amount FROM prm CROSS JOIN billing.payment_reversals r
                JOIN billing.payments p ON p.id = r.payment_id
               WHERE r.effective_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('p')}),
      una AS (SELECT p.client_id, p.currency,
                     p.amount - coalesce((SELECT sum(${signed('amount')}) FROM billing.payment_allocations a
                                           WHERE a.payment_id = p.id AND a.effective_date <= prm.d_to), 0) AS v
                FROM prm CROSS JOIN billing.payments p
               WHERE p.payment_date <= prm.d_to AND ${scoped('p')}
                 AND NOT EXISTS (SELECT 1 FROM billing.payment_reversals r
                                  WHERE r.payment_id = p.id AND r.effective_date <= prm.d_to)),
      coh AS (SELECT inv.client_id, inv.currency,
                     inv.total - coalesce((SELECT sum(c2.total) FROM billing.credit_notes c2
                                            WHERE c2.invoice_id = inv.id AND c2.state = 'ISSUED'
                                              AND c2.issue_date <= prm.d_to), 0) AS net,
                     coalesce((SELECT sum(${signed('invoice_amount')}) FROM billing.payment_allocations a
                                WHERE a.invoice_id = inv.id AND a.effective_date <= prm.d_to), 0) AS collected
                FROM prm CROSS JOIN inv),
      g_inv AS (SELECT client_id, currency, sum(total) AS t, sum(taxable) AS tx, sum(tax_total) AS tt FROM inv GROUP BY 1, 2),
      g_cn AS (SELECT client_id, currency, sum(total) AS t, sum(taxable) AS tx, sum(tax_total) AS tt FROM cn GROUP BY 1, 2),
      g_pay AS (SELECT client_id, currency, sum(amount) AS t FROM pay GROUP BY 1, 2),
      g_rev AS (SELECT client_id, currency, sum(amount) AS t FROM rev GROUP BY 1, 2),
      g_una AS (SELECT client_id, currency, sum(v) AS t FROM una GROUP BY 1, 2 HAVING sum(v) <> 0),
      g_coh AS (SELECT client_id, currency, sum(net) AS net, sum(collected) AS col FROM coh GROUP BY 1, 2),
      keys AS (SELECT client_id, currency FROM g_inv UNION SELECT client_id, currency FROM g_cn
               UNION SELECT client_id, currency FROM g_pay UNION SELECT client_id, currency FROM g_rev
               UNION SELECT client_id, currency FROM g_una),
      base AS (
        SELECT k.client_id, cl.name AS client, k.currency, cu.minor_units AS mu,
               coalesce(gi.t, 0) AS gross, coalesce(gc.t, 0) AS credits,
               coalesce(gi.tx, 0) - coalesce(gc.tx, 0) AS pre_tax, coalesce(gi.tt, 0) - coalesce(gc.tt, 0) AS tax,
               coalesce(gp.t, 0) AS received, coalesce(gr.t, 0) AS reversed, coalesce(gu.t, 0) AS unapplied,
               coalesce(gh.net, 0) AS coh_net, coalesce(gh.col, 0) AS coh_col
          FROM keys k
          JOIN billing.clients cl ON cl.id = k.client_id
          JOIN billing.currencies cu ON cu.code = k.currency
          LEFT JOIN g_inv gi ON gi.client_id = k.client_id AND gi.currency = k.currency
          LEFT JOIN g_cn gc ON gc.client_id = k.client_id AND gc.currency = k.currency
          LEFT JOIN g_pay gp ON gp.client_id = k.client_id AND gp.currency = k.currency
          LEFT JOIN g_rev gr ON gr.client_id = k.client_id AND gr.currency = k.currency
          LEFT JOIN g_una gu ON gu.client_id = k.client_id AND gu.currency = k.currency
          LEFT JOIN g_coh gh ON gh.client_id = k.client_id AND gh.currency = k.currency)`,
    rows: `SELECT client_id::text AS link_id, client, currency, ${m('gross')} AS gross_billed, ${m('credits')} AS credit_notes,
                  ${m('gross - credits')} AS net_billed, ${m('pre_tax')} AS pre_tax_sales, ${m('tax')} AS tax,
                  ${m('received')} AS cash_received, ${m('reversed')} AS reversals,
                  ${m('received - reversed')} AS net_cash, ${m('unapplied')} AS unapplied,
                  ${m('coh_net')} AS cohort_net_billed, ${m('coh_col')} AS cohort_collected,
                  CASE WHEN coh_net > 0 THEN round(100 * coh_col / coh_net, 2)::text END AS collection_rate
             FROM base ORDER BY currency, client, client_id`,
    totals: `SELECT currency, ${m('sum(gross)')} AS gross_billed, ${m('sum(credits)')} AS credit_notes,
                    ${m('sum(gross) - sum(credits)')} AS net_billed, ${m('sum(pre_tax)')} AS pre_tax_sales,
                    ${m('sum(tax)')} AS tax, ${m('sum(received)')} AS cash_received,
                    ${m('sum(reversed)')} AS reversals, ${m('sum(received) - sum(reversed)')} AS net_cash,
                    ${m('sum(unapplied)')} AS unapplied, ${m('sum(coh_net)')} AS cohort_net_billed,
                    ${m('sum(coh_col)')} AS cohort_collected,
                    CASE WHEN sum(coh_net) > 0 THEN round(100 * sum(coh_col) / sum(coh_net), 2)::text END AS collection_rate
               FROM base GROUP BY currency, mu ORDER BY currency`,
  },

  'tax-summary': {
    title: 'Tax summary',
    period: true,
    needsPayments: false,
    columns: [
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'document', label: 'Document', type: 'text' },
      { key: 'code', label: 'Tax', type: 'text' },
      { key: 'rate', label: 'Rate %', type: 'percent' },
      { key: 'documents', label: 'Documents', type: 'number' },
      { key: 'taxable_base', label: 'Taxable value', type: 'money' },
      { key: 'tax_amount', label: 'Tax amount', type: 'money' },
    ],
    notes: [
      'Tax components on invoices issued in the period (excluding those cancelled by the period end), less components on credit notes issued in the period (shown as negative amounts).',
      'Each component carries its own taxable value, so CGST and SGST on one line both show it; the total row adds tax amounts only.',
      'Zero-rated and non-GST invoices without tax components are not listed; see Billed and collected for their pre-tax sales. For filing, the accountant confirms these figures.',
    ],
    ctes: `
      base AS (
        SELECT i.currency, 'INVOICE' AS document, t.code, t.rate, i.id AS doc, t.taxable_base AS b, t.amount AS a
          FROM prm CROSS JOIN billing.invoices i
          JOIN billing.invoice_items ii ON ii.invoice_id = i.id
          JOIN billing.invoice_taxes t ON t.invoice_item_id = ii.id
         WHERE ${issuedAsOf('prm.d_to')} AND i.issue_date >= prm.d_from AND ${scoped('i')}
        UNION ALL
        SELECT cn.currency, 'CREDIT_NOTE', t.code, t.rate, cn.id, -ci.taxable, -t.amount
          FROM prm CROSS JOIN billing.credit_notes cn
          JOIN billing.credit_note_items ci ON ci.credit_note_id = cn.id
          JOIN billing.credit_note_taxes t ON t.credit_note_item_id = ci.id
         WHERE cn.state = 'ISSUED' AND cn.issue_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('cn')}),
      g AS (SELECT b2.currency, cu.minor_units AS mu, b2.document, b2.code, b2.rate, count(DISTINCT b2.doc) AS n,
                   sum(b2.b) AS b, sum(b2.a) AS a
              FROM base b2 JOIN billing.currencies cu ON cu.code = b2.currency
             GROUP BY b2.currency, cu.minor_units, b2.document, b2.code, b2.rate)`,
    rows: `SELECT currency, document, code, trim_scale(rate)::text AS rate, n::text AS documents,
                  ${m('b')} AS taxable_base, ${m('a')} AS tax_amount
             FROM g ORDER BY currency, document DESC, code, rate`,
    totals: `SELECT currency, sum(n)::text AS documents, ${m('sum(a)')} AS tax_amount
               FROM g GROUP BY currency, mu ORDER BY currency`,
  },

  'client-statement': {
    title: 'Client statement',
    period: true,
    needsClient: true,
    needsPayments: true,
    columns: [
      { key: 'date', label: 'Date', type: 'date' },
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'entry', label: 'Entry', type: 'text' },
      { key: 'reference', label: 'Reference', type: 'text' },
      { key: 'debit', label: 'Charges', type: 'money' },
      { key: 'credit', label: 'Payments and credits', type: 'money' },
      { key: 'balance', label: 'Balance', type: 'money' },
    ],
    notes: [
      'Opening balance: everything dated before the period start. Invoices by issue date, cancellations by cancellation date, credit notes by issue date, payments by payment date, reversals by effective date.',
      'Balance is what the client owes in that currency, net of unapplied payments.',
    ],
    ctes: `
      ent AS (
        SELECT i.currency, i.issue_date AS d, 1 AS seq, 'Invoice' AS entry, dn.number AS ref, s.total AS dr, 0 AS cr, i.id AS src
          FROM prm CROSS JOIN billing.invoices i JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
          LEFT JOIN billing.document_numbers dn ON dn.invoice_id = i.id
         WHERE i.issued_at IS NOT NULL AND i.client_id = prm.client
        UNION ALL
        SELECT i.currency, coalesce(i.cancellation_date, i.issue_date), 2, 'Invoice cancelled', dn.number, 0, s.total, i.id
          FROM prm CROSS JOIN billing.invoices i JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
          LEFT JOIN billing.document_numbers dn ON dn.invoice_id = i.id
         WHERE i.issued_at IS NOT NULL AND i.state = 'CANCELLED' AND i.client_id = prm.client
        UNION ALL
        SELECT cn.currency, cn.issue_date, 3, 'Credit note', dn.number, 0, cn.total, cn.id
          FROM prm CROSS JOIN billing.credit_notes cn
          LEFT JOIN billing.document_numbers dn ON dn.credit_note_id = cn.id
         WHERE cn.state = 'ISSUED' AND cn.client_id = prm.client
        UNION ALL
        SELECT p.currency, p.payment_date, 4, 'Payment', coalesce(rc.number, p.reference), 0, p.amount, p.id
          FROM prm CROSS JOIN billing.payments p
          LEFT JOIN billing.receipts r ON r.payment_id = p.id
          LEFT JOIN billing.document_numbers rc ON rc.receipt_id = r.id
         WHERE p.client_id = prm.client
        UNION ALL
        SELECT p.currency, rv.effective_date, 5, 'Payment reversed', coalesce(rc.number, p.reference), rv.amount, 0, rv.id
          FROM prm CROSS JOIN billing.payment_reversals rv JOIN billing.payments p ON p.id = rv.payment_id
          LEFT JOIN billing.receipts r ON r.payment_id = p.id
          LEFT JOIN billing.document_numbers rc ON rc.receipt_id = r.id
         WHERE p.client_id = prm.client),
      scoped_ent AS (SELECT ent.* FROM prm CROSS JOIN ent WHERE ent.d <= prm.d_to AND (prm.cur IS NULL OR ent.currency = prm.cur)),
      opening AS (SELECT currency, sum(dr - cr) AS v FROM prm CROSS JOIN scoped_ent e WHERE e.d < prm.d_from GROUP BY currency),
      base AS (
        SELECT o.currency, prm.d_from AS d, 0 AS seq, 'Opening balance' AS entry, NULL::varchar AS ref,
               NULL::numeric AS dr, NULL::numeric AS cr, o.v AS bal, NULL::uuid AS src
          FROM prm CROSS JOIN opening o
        UNION ALL
        SELECT e.currency, e.d, e.seq, e.entry, e.ref, e.dr, e.cr,
               coalesce((SELECT v FROM opening o WHERE o.currency = e.currency), 0)
                 + sum(e.dr - e.cr) OVER (PARTITION BY e.currency ORDER BY e.d, e.seq, e.src),
               e.src
          FROM prm CROSS JOIN scoped_ent e WHERE e.d >= prm.d_from),
      b2 AS (SELECT base.*, cu.minor_units AS mu FROM base JOIN billing.currencies cu ON cu.code = base.currency)`,
    rows: `SELECT d::text AS date, currency, entry, ref AS reference, ${m('dr')} AS debit, ${m('cr')} AS credit,
                  ${m('bal')} AS balance
             FROM b2 ORDER BY currency, d, seq, src NULLS FIRST`,
    totals: `SELECT currency, ${m('coalesce(sum(dr), 0)')} AS debit, ${m('coalesce(sum(cr), 0)')} AS credit,
                    ${m('coalesce(sum(bal) FILTER (WHERE seq = 0), 0) + coalesce(sum(dr), 0) - coalesce(sum(cr), 0)')} AS balance
               FROM b2 GROUP BY currency, mu ORDER BY currency`,
  },

  'service-analysis': {
    title: 'Sales by service',
    period: true,
    needsPayments: false,
    columns: [
      { key: 'service', label: 'Service', type: 'text' },
      { key: 'sac_hsn', label: 'SAC/HSN', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'invoices', label: 'Invoices', type: 'number' },
      { key: 'quantity', label: 'Quantity', type: 'number' },
      { key: 'taxable', label: 'Taxable value', type: 'money' },
      { key: 'tax', label: 'Tax', type: 'money' },
      { key: 'billed', label: 'Billed', type: 'money' },
      { key: 'credited', label: 'Credited', type: 'money' },
      { key: 'net', label: 'Net billed', type: 'money' },
    ],
    notes: [
      'Invoice lines on invoices issued in the period (excluding those cancelled by the period end), grouped by catalogue service and SAC/HSN. Credited: credit note lines issued in the period against those services.',
    ],
    ctes: `
      f AS (
        SELECT i.currency, coalesce(sv.name, 'Other (no catalogue service)') AS service, ii.sac_hsn,
               i.id AS inv, ii.quantity AS q, ii.taxable AS tx, ii.tax_total AS tt, ii.line_total AS billed, 0 AS credited
          FROM prm CROSS JOIN billing.invoices i
          JOIN billing.invoice_items ii ON ii.invoice_id = i.id
          LEFT JOIN billing.services sv ON sv.id = ii.service_id
         WHERE ${issuedAsOf('prm.d_to')} AND i.issue_date >= prm.d_from AND ${scoped('i')}
        UNION ALL
        SELECT cn.currency, coalesce(sv.name, 'Other (no catalogue service)'), ii.sac_hsn,
               NULL, 0, 0, 0, 0, ci.total
          FROM prm CROSS JOIN billing.credit_notes cn
          JOIN billing.credit_note_items ci ON ci.credit_note_id = cn.id
          JOIN billing.invoice_items ii ON ii.id = ci.invoice_item_id
          LEFT JOIN billing.services sv ON sv.id = ii.service_id
         WHERE cn.state = 'ISSUED' AND cn.issue_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('cn')}),
      base AS (SELECT f.currency, cu.minor_units AS mu, f.service, f.sac_hsn, count(DISTINCT f.inv) AS n,
                      sum(f.q) AS q, sum(f.tx) AS tx, sum(f.tt) AS tt, sum(f.billed) AS billed, sum(f.credited) AS credited
                 FROM f JOIN billing.currencies cu ON cu.code = f.currency
                GROUP BY f.currency, cu.minor_units, f.service, f.sac_hsn)`,
    rows: `SELECT service, sac_hsn, currency, n::text AS invoices, trim_scale(q)::text AS quantity,
                  ${m('tx')} AS taxable, ${m('tt')} AS tax, ${m('billed')} AS billed, ${m('credited')} AS credited,
                  ${m('billed - credited')} AS net
             FROM base ORDER BY currency, billed DESC, service, sac_hsn NULLS FIRST`,
    totals: `SELECT currency, ${m('sum(tx)')} AS taxable, ${m('sum(tt)')} AS tax, ${m('sum(billed)')} AS billed,
                    ${m('sum(credited)')} AS credited, ${m('sum(billed) - sum(credited)')} AS net
               FROM base GROUP BY currency, mu ORDER BY currency`,
  },

  'currency-analysis': {
    title: 'Currency and FX',
    period: true,
    needsPayments: true,
    columns: [
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'invoices', label: 'Invoices', type: 'number' },
      { key: 'net_billed', label: 'Net billed', type: 'money' },
      { key: 'net_cash', label: 'Net cash collected', type: 'money' },
      { key: 'reporting_currency', label: 'Reporting currency', type: 'text' },
      { key: 'net_billed_reporting', label: 'Net billed (reporting)', type: 'money' },
      { key: 'net_cash_reporting', label: 'Net cash (reporting)', type: 'money' },
      { key: 'missing_rates', label: 'Without a frozen rate', type: 'number' },
    ],
    notes: [
      'Original-currency figures follow the Billed and collected definitions. Reporting equivalents use the rate frozen on each document when it was issued or recorded (credit notes use their invoice’s rate; reversals their payment’s rate), never a current rate.',
      'The total row adds reporting equivalents only. Documents without a frozen reporting rate are counted, not converted.',
    ],
    ctes: `
      rc AS (SELECT cs.base_currency AS code, cu.minor_units AS rmu FROM billing.company_settings cs
               JOIN billing.currencies cu ON cu.code = cs.base_currency),
      inv AS (SELECT i.currency, s.total, CASE WHEN s.reporting_currency = rc.code THEN s.reporting_total END AS rt
                FROM prm CROSS JOIN rc CROSS JOIN billing.invoices i JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
               WHERE ${issuedAsOf('prm.d_to')} AND i.issue_date >= prm.d_from AND ${scoped('i')}),
      cn AS (SELECT cn.currency, cn.total,
                    CASE WHEN s.reporting_currency = rc.code THEN cn.total * s.reporting_rate END AS rt
               FROM prm CROSS JOIN rc CROSS JOIN billing.credit_notes cn
               JOIN billing.invoice_snapshots s ON s.invoice_id = cn.invoice_id
              WHERE cn.state = 'ISSUED' AND cn.issue_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('cn')}),
      pay AS (SELECT p.currency, p.amount, p.reporting_amount AS rt FROM prm CROSS JOIN billing.payments p
               WHERE p.payment_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('p')}),
      rev AS (SELECT p.currency, r.amount, r.amount * p.reporting_rate AS rt
                FROM prm CROSS JOIN billing.payment_reversals r JOIN billing.payments p ON p.id = r.payment_id
               WHERE r.effective_date BETWEEN prm.d_from AND prm.d_to AND ${scoped('p')}),
      f AS (SELECT currency, 1 AS n, total AS billed, 0 AS cash, rt AS billed_r, 0 AS cash_r, (rt IS NULL)::int AS miss FROM inv
            UNION ALL SELECT currency, 0, -total, 0, -rt, 0, (rt IS NULL)::int FROM cn
            UNION ALL SELECT currency, 0, 0, amount, 0, rt, (rt IS NULL)::int FROM pay
            UNION ALL SELECT currency, 0, 0, -amount, 0, -rt, (rt IS NULL)::int FROM rev),
      base AS (SELECT f.currency, cu.minor_units AS mu, rc.code AS rcode, rc.rmu, sum(f.n) AS n,
                      sum(f.billed) AS billed, sum(f.cash) AS cash, sum(f.billed_r) AS billed_r,
                      sum(f.cash_r) AS cash_r, sum(f.miss) AS miss
                 FROM f JOIN billing.currencies cu ON cu.code = f.currency CROSS JOIN rc
                GROUP BY f.currency, cu.minor_units, rc.code, rc.rmu)`,
    rows: `SELECT currency, n::text AS invoices, ${m('billed')} AS net_billed, ${m('cash')} AS net_cash,
                  rcode AS reporting_currency, ${m('billed_r', 'rmu')} AS net_billed_reporting,
                  ${m('cash_r', 'rmu')} AS net_cash_reporting, miss::text AS missing_rates
             FROM base ORDER BY currency`,
    totals: `SELECT rcode AS currency, rcode AS reporting_currency, sum(n)::text AS invoices,
                    ${m('sum(billed_r)', 'rmu')} AS net_billed_reporting, ${m('sum(cash_r)', 'rmu')} AS net_cash_reporting,
                    sum(miss)::text AS missing_rates
               FROM base GROUP BY rcode, rmu`,
  },
};

export interface ReportResult {
  readonly type: ReportType;
  readonly params: ReportParams;
  readonly rows: Record<string, string | null>[];
  readonly totals: Record<string, string | null>[];
  readonly rowCount: number;
  readonly links: (string | null)[];
}

/** Rows, totals and count from one snapshot. `limit` bounds the rows returned. */
export async function runReport(
  pool: pg.Pool,
  type: ReportType,
  params: ReportParams,
  limit: number,
): Promise<ReportResult> {
  const def = DEFINITIONS[type];
  const head = `WITH ${PRM}, ${def.ctes}`;
  const args = [params.asOf, params.from, params.to, params.clientId, params.currency];
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = await c.query<Record<string, string | null>>(
      `${head} ${def.rows} LIMIT ${String(Math.max(0, Math.trunc(limit)))}`,
      args,
    );
    const count = await c.query<{ n: string }>(
      `${head} SELECT count(*)::text AS n FROM (${def.rows}) q`,
      args,
    );
    const totals = await c.query<Record<string, string | null>>(`${head} ${def.totals}`, args);
    await c.query('COMMIT');
    const keys = def.columns.map((col) => col.key);
    const shape = (r: Record<string, string | null>) =>
      Object.fromEntries(keys.map((k) => [k, r[k] ?? null]));
    return {
      type,
      params,
      rows: rows.rows.map(shape),
      links: rows.rows.map((r) => (def.link === undefined ? null : (r.link_id ?? null))),
      totals: totals.rows.map(shape),
      rowCount: Number(count.rows[0]?.n ?? 0),
    };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

function fieldError(path: string, code: string, message: string): ApiError {
  return new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });
}

const TypeParams = z.strictObject({ type: z.enum(REPORT_TYPES) });
type Filters = Omit<z.output<typeof ReportQuery>, never>;

/** Defaults: cutoff today (company timezone); period = financial year to the cutoff. */
async function resolveParams(
  pool: pg.Pool,
  type: ReportType,
  q: Filters,
  where: 'query' | 'body',
): Promise<ReportParams> {
  const def = DEFINITIONS[type];
  const tz =
    (await pool.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings'))
      .rows[0]?.timezone ?? 'Asia/Kolkata';
  const today = localDate(new Date(), tz);
  const to = q.to ?? q.asOf ?? today;
  const year = Number(to.slice(0, 4)) - (Number(to.slice(5, 7)) >= 4 ? 0 : 1);
  const from = q.from ?? `${String(year)}-04-01`;
  if (def.period && from > to)
    throw fieldError(`${where}.from`, 'after_end', 'Start must be on or before end');
  if (def.needsClient === true && q.clientId === undefined)
    throw fieldError(`${where}.clientId`, 'required', 'Choose a client');
  if (q.clientId !== undefined) {
    const found = await pool.query('SELECT 1 FROM billing.clients WHERE id = $1', [q.clientId]);
    if (found.rowCount === 0) throw new ApiError('NOT_FOUND');
  }
  return {
    // Period reports measure balances at the period end; aging at the cutoff.
    asOf: def.period ? to : (q.asOf ?? today),
    from,
    to,
    clientId: q.clientId ?? null,
    currency: q.currency ?? null,
  };
}

function toReport(def: Definition, r: ReportResult, generatedAt: Date): z.input<typeof Report> {
  return {
    type: r.type,
    title: def.title,
    asOf: r.params.asOf,
    from: def.period ? r.params.from : null,
    to: def.period ? r.params.to : null,
    clientId: r.params.clientId,
    currency: r.params.currency,
    columns: def.columns.map((c) => ({ key: c.key, label: c.label, type: c.type })),
    rows: r.rows,
    links: def.link === undefined ? null : { kind: def.link, ids: r.links },
    rowCount: r.rowCount,
    truncated: r.rowCount > r.rows.length,
    totals: r.totals,
    notes: [...def.notes],
    generatedAt: generatedAt.toISOString(),
  };
}

/** The export table: a row-type column, then the report's columns; totals follow the rows. */
export function exportSheets(def: Definition, r: ReportResult, generatedAt: Date): Sheet[] {
  const keys = def.columns.map((c) => c.key);
  const table: Sheet = {
    name: def.title,
    header: ['Row', ...def.columns.map((c) => c.label)],
    types: ['text', ...def.columns.map((c) => c.type)],
    rows: [
      ...r.rows.map((row) => ['DETAIL', ...keys.map((k) => row[k] ?? null)]),
      ...r.totals.map((row) => ['TOTAL', ...keys.map((k) => row[k] ?? null)]),
    ],
  };
  const about: Sheet = {
    name: 'About',
    header: ['Field', 'Value'],
    types: ['text', 'text'],
    rows: [
      ['Report', def.title],
      ['Cutoff (as of)', r.params.asOf],
      ...(def.period
        ? [
            ['Period from', r.params.from],
            ['Period to', r.params.to],
          ]
        : []),
      ['Client filter', r.params.clientId ?? 'All clients'],
      ['Currency filter', r.params.currency ?? 'All currencies'],
      ['Rows', String(r.rowCount)],
      ['Generated at (UTC)', generatedAt.toISOString()],
      ...def.notes.map((n) => ['Definition', n]),
    ],
  };
  return [table, about];
}

export function registerReportRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger },
): void {
  const { pool, logger } = deps;
  const requestIdOf = (res: Response) => String(res.locals.requestId);
  const allowed = (res: Response, def: Definition) => {
    if (def.needsPayments && !principalOf(res).permissions.has('payment.read'))
      throw new ApiError('FORBIDDEN');
  };

  router.get('/reports/:type', requirePermission('report.read'), async (req, res) => {
    const { type } = parseRequest(TypeParams, 'params', req.params);
    const def = DEFINITIONS[type];
    allowed(res, def);
    const q = parseRequest(ReportQuery, 'query', req.query);
    const params = await resolveParams(pool, type, q, 'query');
    const result = await runReport(pool, type, params, REPORT_VIEW_ROWS);
    res.setHeader('Cache-Control', 'no-store');
    sendContract(res, logger, dataEnvelope(Report), {
      data: toReport(def, result, new Date()),
      requestId: requestIdOf(res),
    });
  });

  // POST: an export is audited (data leaving the system), so it is not a GET.
  router.post('/reports/:type/export', requirePermission('report.export'), async (req, res) => {
    const { type } = parseRequest(TypeParams, 'params', req.params);
    const def = DEFINITIONS[type];
    allowed(res, def);
    const { format, ...filters } = parseRequest(ReportExportInput, 'body', req.body);
    const params = await resolveParams(pool, type, filters, 'body');
    const result = await runReport(pool, type, params, REPORT_EXPORT_MAX_ROWS + 1);
    if (result.rowCount > REPORT_EXPORT_MAX_ROWS)
      throw fieldError(
        'body',
        'too_many_rows',
        `More than ${String(REPORT_EXPORT_MAX_ROWS)} rows; narrow the dates, client or currency`,
      );
    const generatedAt = new Date();
    const sheets = exportSheets(def, result, generatedAt);
    const file = format === 'csv' ? toCsv(sheets[0] as Sheet) : toXlsx(sheets);
    const sha256 = createHash('sha256').update(file).digest('hex');
    await audit(pool, {
      actorId: principalOf(res).userId,
      action: 'report.exported',
      entityType: 'report',
      entityId: null,
      requestId: requestIdOf(res),
      summary: {
        report: type,
        format,
        asOf: params.asOf,
        ...(def.period ? { from: params.from, to: params.to } : {}),
        clientId: params.clientId,
        currency: params.currency,
        rows: result.rowCount,
        sha256,
      },
    });
    const stamp = def.period ? `${params.from}_${params.to}` : params.asOf;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Type',
      format === 'csv'
        ? 'text/csv; charset=utf-8'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${type}_${stamp}.${format}"`);
    res.setHeader('X-Content-SHA256', sha256);
    res.status(200).send(file);
  });
}
