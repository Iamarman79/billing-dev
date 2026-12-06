import { parseDecimal, toFixed } from '@billing/billing-engine';
import type { Logger } from '@billing/shared';
import { Dashboard, dataEnvelope } from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import type { z } from 'zod';
import { requirePermission } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { iso } from '../lib/db.js';
import { financialYearOf, localDate } from '../settings/repository.js';

/**
 * Dashboard (IMP-23; SRS-005 §10, S-03): every figure comes from the ledger views and
 * snapshots, grouped by currency (never summed across currencies).
 * - billed: totals of invoices issued in the financial year (cancelled excluded), less
 *   credit notes issued in the year (BSD-006: "gross billed less issued credit notes by
 *   their effective dates");
 * - collected: net allocations effective in the financial year;
 * - outstanding / overdue: current balances of issued invoices (overdue = past due date).
 */
const requestIdOf = (res: Response) => String(res.locals.requestId);

export async function dashboard(
  pool: pg.Pool,
  now = new Date(),
): Promise<z.input<typeof Dashboard>> {
  const tz =
    (await pool.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings'))
      .rows[0]?.timezone ?? 'Asia/Kolkata';
  const today = localDate(now, tz);
  const fy = financialYearOf(today);
  const start = `${fy.slice(0, 4)}-04-01`;
  const end = `${String(Number(fy.slice(0, 4)) + 1)}-03-31`;
  const r = await pool.query<{
    currency: string;
    minor_units: number;
    billed: string;
    collected: string;
    outstanding: string;
    overdue: string;
    overdue_count: string;
  }>(
    `WITH cur AS (
       SELECT DISTINCT i.currency FROM billing.invoices i WHERE i.state IN ('ISSUED', 'CANCELLED') AND i.currency IS NOT NULL
     )
     SELECT c.currency, cc.minor_units,
       ((SELECT coalesce(sum(s.total), 0) FROM billing.invoices i JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
         WHERE i.currency = c.currency AND i.state = 'ISSUED' AND i.issue_date BETWEEN $1 AND $2)
       - (SELECT coalesce(sum(cn.total), 0) FROM billing.credit_notes cn
           WHERE cn.currency = c.currency AND cn.state = 'ISSUED' AND cn.issue_date BETWEEN $1 AND $2))::text AS billed,
       (SELECT coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.invoice_amount ELSE -a.invoice_amount END), 0)
          FROM billing.payment_allocations a JOIN billing.invoices i ON i.id = a.invoice_id
         WHERE i.currency = c.currency AND a.effective_date BETWEEN $1 AND $2)::text AS collected,
       (SELECT coalesce(sum(b.balance), 0) FROM billing.invoice_balances b WHERE b.currency = c.currency AND b.state = 'ISSUED')::text AS outstanding,
       (SELECT coalesce(sum(b.balance), 0) FROM billing.invoice_balances b
         WHERE b.currency = c.currency AND b.state = 'ISSUED' AND b.balance > 0 AND b.due_date < $3)::text AS overdue,
       (SELECT count(*) FROM billing.invoice_balances b
         WHERE b.currency = c.currency AND b.state = 'ISSUED' AND b.balance > 0 AND b.due_date < $3)::text AS overdue_count
       FROM cur c JOIN billing.currencies cc ON cc.code = c.currency
      ORDER BY c.currency`,
    [start, end, today],
  );
  const work = (
    await pool.query<{ drafts: string; pending: string; approved: string; pdf_failed: string }>(
      `SELECT count(*) FILTER (WHERE state = 'DRAFT')::text AS drafts,
              count(*) FILTER (WHERE state = 'PENDING_APPROVAL')::text AS pending,
              count(*) FILTER (WHERE state = 'APPROVED')::text AS approved,
              (SELECT count(*) FROM billing.documents d WHERE d.kind = 'INVOICE_PDF' AND d.status = 'FAILED')::text AS pdf_failed
         FROM billing.invoices`,
    )
  ).rows[0];
  const recent = await pool.query<{
    id: string;
    number: string | null;
    client_name: string | null;
    state: string;
    currency: string | null;
    total: string | null;
    minor_units: number | null;
    updated_at: Date;
  }>(
    `SELECT i.id, dn.number, c.name AS client_name, i.state, i.currency, s.total::text, cur.minor_units, i.updated_at
       FROM billing.invoices i
       LEFT JOIN billing.document_numbers dn ON dn.invoice_id = i.id
       LEFT JOIN billing.clients c ON c.id = i.client_id
       LEFT JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
       LEFT JOIN billing.currencies cur ON cur.code = i.currency
      ORDER BY i.updated_at DESC, i.id LIMIT 8`,
  );
  const m = (v: string, n: number) => toFixed(parseDecimal(v, { allowNegative: true }), n);
  return {
    financialYear: fy,
    asOf: today,
    currencies: r.rows.map((x) => ({
      currency: x.currency,
      billed: m(x.billed, x.minor_units),
      collected: m(x.collected, x.minor_units),
      outstanding: m(x.outstanding, x.minor_units),
      overdue: m(x.overdue, x.minor_units),
      overdueCount: Number(x.overdue_count),
    })),
    work: {
      drafts: Number(work?.drafts ?? 0),
      awaitingApproval: Number(work?.pending ?? 0),
      readyToIssue: Number(work?.approved ?? 0),
      pdfFailed: Number(work?.pdf_failed ?? 0),
    },
    recent: recent.rows.map((x) => ({
      id: x.id,
      number: x.number,
      clientName: x.client_name,
      state: x.state,
      currency: x.currency,
      total: x.total === null || x.minor_units === null ? null : m(x.total, x.minor_units),
      updatedAt: iso(x.updated_at) ?? '',
    })),
  };
}

export function registerDashboardRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger },
): void {
  router.get('/dashboard', requirePermission('dashboard.read'), async (_req, res) => {
    sendContract(res, deps.logger, dataEnvelope(Dashboard), {
      data: await dashboard(deps.pool),
      requestId: requestIdOf(res),
    });
  });
}
