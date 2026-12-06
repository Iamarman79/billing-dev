import { createHash } from 'node:crypto';
import { cmp, fitsScale, parseDecimal, sub, toFixed } from '@billing/billing-engine';
import type { Logger } from '@billing/shared';
import {
  Receipt,
  ReceiptInput,
  Settlement,
  SettlementInput,
  dataEnvelope,
  documentNumberProblem,
  formatDocumentNumber,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { type Db, audit, iso, withTransaction } from '../lib/db.js';
import { canonicalJson, idempotencyKeyOf, requestHash, runIdempotent } from '../lib/idempotency.js';
import { financialYearOf, localDate } from '../settings/repository.js';

/**
 * Receipts and bank settlements (IMP-27; SRS-005 SR-15.1–2; BSD-006 §12):
 * - a receipt is one numbered original per payment, frozen from the ledger as it stood;
 *   reversal never deletes it, its status is derived (REVERSED);
 * - settlements are appended versions; gross − fee = net; RECONCILED only if gross equals
 *   the principal, otherwise a DISCREPANCY needs a reason; fees never touch allocations;
 *   another currency needs an approved SETTLEMENT rate (no unapproved FX).
 */
const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });
const requestIdOf = (res: Response) => String(res.locals.requestId);
const IdParams = z.strictObject({ id: z.uuid() });
interface Actor {
  userId: string;
  requestId: string;
}
interface ReceiptPayload {
  amount: string;
  currency: string;
  clientName: string;
  allocations: { invoiceNumber: string | null; amount: string }[];
  unapplied: string;
}

export function createReceiptService(pool: pg.Pool) {
  async function lockPayment(c: pg.PoolClient, id: string) {
    const peek = (
      await c.query<{ client_id: string }>('SELECT client_id FROM billing.payments WHERE id = $1', [
        id,
      ])
    ).rows[0];
    if (peek === undefined) throw new ApiError('NOT_FOUND');
    await c.query('SELECT 1 FROM billing.clients WHERE id = $1 FOR UPDATE', [peek.client_id]);
    await c.query("SELECT pg_advisory_xact_lock(hashtext('billing.payment:' || $1))", [id]);
    const p = (
      await c.query<{
        amount: string;
        currency: string;
        minor_units: number;
        reversed: boolean;
        available: string;
        client_name: string;
      }>(
        `SELECT b.amount::text, b.currency, cur.minor_units, b.reversed, b.available::text, cl.name AS client_name
           FROM billing.payment_balances b
           JOIN billing.currencies cur ON cur.code = b.currency
           JOIN billing.clients cl ON cl.id = b.client_id
          WHERE b.payment_id = $1`,
        [id],
      )
    ).rows[0];
    if (p === undefined) throw new ApiError('NOT_FOUND');
    return p;
  }

  async function getReceipt(c: Db, paymentId: string): Promise<z.input<typeof Receipt> | null> {
    const r = (
      await c.query<{
        id: string;
        number: string;
        issue_date: string;
        snapshot: ReceiptPayload;
        issued_by: string;
        created_at: Date;
        reversed: boolean;
      }>(
        `SELECT r.id, dn.number, r.issue_date::text, r.snapshot, u.display_name AS issued_by, r.created_at,
                EXISTS (SELECT 1 FROM billing.payment_reversals pr WHERE pr.payment_id = r.payment_id) AS reversed
           FROM billing.receipts r
           JOIN billing.document_numbers dn ON dn.receipt_id = r.id
           JOIN billing.users u ON u.id = r.issued_by
          WHERE r.payment_id = $1`,
        [paymentId],
      )
    ).rows[0];
    if (r === undefined) return null;
    return {
      id: r.id,
      paymentId,
      number: r.number,
      issueDate: r.issue_date,
      status: r.reversed ? 'REVERSED' : 'VALID',
      ...r.snapshot,
      issuedBy: r.issued_by,
      createdAt: iso(r.created_at) ?? '',
    };
  }

  async function settlements(c: Db, paymentId: string): Promise<z.input<typeof Settlement>[]> {
    const rows = await c.query<{
      version: number;
      status: z.output<typeof Settlement>['status'];
      settlement_date: string | null;
      currency: string | null;
      minor_units: number | null;
      gross: string | null;
      fee: string | null;
      net: string | null;
      rate: string | null;
      reason: string | null;
      actor: string;
      created_at: Date;
    }>(
      `SELECT s.version, s.status, s.settlement_date::text, s.currency, cur.minor_units, s.gross::text, s.fee::text,
              s.net::text, s.rate::text, s.reason, u.display_name AS actor, s.created_at
         FROM billing.settlements s
         JOIN billing.users u ON u.id = s.actor_id
         LEFT JOIN billing.currencies cur ON cur.code = s.currency
        WHERE s.payment_id = $1 ORDER BY s.version DESC`,
      [paymentId],
    );
    const m = (v: string | null, minor: number | null) =>
      v === null ? null : toFixed(parseDecimal(v), minor ?? 2);
    return rows.rows.map((s) => ({
      version: s.version,
      status: s.status,
      settlementDate: s.settlement_date,
      currency: s.currency,
      gross: m(s.gross, s.minor_units),
      fee: m(s.fee, s.minor_units),
      net: m(s.net, s.minor_units),
      rate:
        s.rate === null
          ? null
          : toFixed(parseDecimal(s.rate, { maxScale: 12 }), 12).replace(/\.?0+$/, ''),
      reason: s.reason,
      actor: s.actor,
      createdAt: iso(s.created_at) ?? '',
    }));
  }

  return {
    getReceipt: (paymentId: string) => getReceipt(pool, paymentId),
    settlements: (paymentId: string) => settlements(pool, paymentId),

    /** Issues the payment's receipt once (idempotent; a second request returns it). */
    async issueReceipt(
      paymentId: string,
      input: z.output<typeof ReceiptInput>,
      key: string,
      actor: Actor,
    ) {
      await withTransaction(pool, async (c) => {
        await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'receipt.issue',
            key,
            hash: requestHash({
              route: 'POST /payments/:id/receipt',
              resourceId: paymentId,
              body: input,
            }),
          },
          async () => {
            const p = await lockPayment(c, paymentId);
            if ((await getReceipt(c, paymentId)) !== null)
              throw fieldError('body', 'exists', 'This payment already has a receipt');
            if (p.reversed)
              throw fieldError('body', 'reversed', 'A reversed payment gets no new receipt');
            const reg = (
              await c.query<{ status: string }>(
                'SELECT status FROM billing.tax_registrations WHERE id = $1',
                [input.registrationId],
              )
            ).rows[0];
            if (reg?.status !== 'APPROVED')
              throw fieldError('body.registrationId', 'invalid', 'Choose an approved registration');
            const tz =
              (await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings'))
                .rows[0]?.timezone ?? 'Asia/Kolkata';
            const issueDate = localDate(new Date(), tz);
            const fy = financialYearOf(issueDate);
            const sq = (
              await c.query<{ id: string; prefix: string; padding: number; next_value: string }>(
                `SELECT id, prefix, padding, next_value::text FROM billing.invoice_sequences
                  WHERE registration_id = $1 AND document_type = 'RECEIPT' AND financial_year = $2 FOR UPDATE`,
                [input.registrationId, fy],
              )
            ).rows[0];
            if (sq === undefined)
              throw fieldError(
                'body.registrationId',
                'no_sequence',
                `There is no receipt number sequence for financial year ${fy}. An administrator can add one in Settings → Numbering.`,
              );
            const ordinal = Number(sq.next_value);
            const problem = documentNumberProblem(sq.prefix, ordinal, sq.padding);
            if (problem !== null) throw fieldError('body', 'number_format', problem);
            const number = formatDocumentNumber(sq.prefix, ordinal, sq.padding);
            await c.query(
              'UPDATE billing.invoice_sequences SET next_value = next_value + 1 WHERE id = $1',
              [sq.id],
            );
            // Net allocations per invoice, as they stand now.
            const allocs = await c.query<{ number: string | null; net: string }>(
              `SELECT dn.number, sum(CASE a.kind WHEN 'APPLY' THEN a.amount ELSE -a.amount END)::text AS net
                 FROM billing.payment_allocations a
                 LEFT JOIN billing.document_numbers dn ON dn.invoice_id = a.invoice_id
                WHERE a.payment_id = $1 GROUP BY a.invoice_id, dn.number
               HAVING sum(CASE a.kind WHEN 'APPLY' THEN a.amount ELSE -a.amount END) > 0
                ORDER BY dn.number`,
              [paymentId],
            );
            const m = (v: string) =>
              toFixed(parseDecimal(v, { allowNegative: true }), p.minor_units);
            const payload: ReceiptPayload = {
              amount: m(p.amount),
              currency: p.currency,
              clientName: p.client_name,
              allocations: allocs.rows.map((a) => ({ invoiceNumber: a.number, amount: m(a.net) })),
              unapplied: m(p.available),
            };
            const snapshot = { schemaVersion: 1, kind: 'RECEIPT', number, issueDate, ...payload };
            const ins = await c.query<{ id: string }>(
              `INSERT INTO billing.receipts (payment_id, registration_id, issue_date, snapshot, snapshot_hash, issued_by, request_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
              [
                paymentId,
                input.registrationId,
                issueDate,
                JSON.stringify(payload),
                createHash('sha256').update(canonicalJson(snapshot)).digest('hex'),
                actor.userId,
                actor.requestId,
              ],
            );
            const id = ins.rows[0]?.id ?? '';
            await c.query(
              `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, receipt_id)
               VALUES ($1, $2, $3, $4, $5, 'ISSUED', $6)`,
              [sq.id, input.registrationId, fy, ordinal, number, id],
            );
            await audit(c, {
              actorId: actor.userId,
              action: 'receipt.issued',
              entityType: 'payment',
              entityId: paymentId,
              requestId: actor.requestId,
              summary: { number },
            });
            return { status: 201, body: { id }, resourceId: id };
          },
        );
      });
    },

    /** Appends a settlement version; the database re-checks every rule. */
    async settle(paymentId: string, input: z.output<typeof SettlementInput>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const p = await lockPayment(c, paymentId);
        if (p.reversed) throw fieldError('body', 'reversed', 'This payment was reversed');
        const latest = Number(
          (
            await c.query<{ v: string }>(
              'SELECT coalesce(max(version), 0)::text AS v FROM billing.settlements WHERE payment_id = $1',
              [paymentId],
            )
          ).rows[0]?.v ?? '0',
        );
        if (latest !== input.expectedVersion)
          throw new ApiError('REVISION_CONFLICT', { latestRevision: latest });
        const currency = input.currency ?? p.currency;
        const cur = (
          await c.query<{ minor_units: number }>(
            'SELECT minor_units FROM billing.currencies WHERE code = $1',
            [currency],
          )
        ).rows[0];
        if (cur === undefined) throw fieldError('body.currency', 'not_found', 'Unknown currency');
        let rate: string | null = null;
        if (currency !== p.currency) {
          if (input.rateId === undefined)
            throw fieldError(
              'body.rateId',
              'required',
              `Settled in ${currency}: choose the approved ${p.currency} → ${currency} settlement rate`,
            );
          const fx = (
            await c.query<{
              rate: string;
              purpose: string;
              from_currency: string;
              to_currency: string;
            }>(
              'SELECT rate::text, purpose, from_currency, to_currency FROM billing.exchange_rates WHERE id = $1',
              [input.rateId],
            )
          ).rows[0];
          if (
            fx?.purpose !== 'SETTLEMENT' ||
            fx.from_currency !== p.currency ||
            fx.to_currency !== currency
          )
            throw fieldError(
              'body.rateId',
              'invalid',
              'Use an approved settlement rate for this currency pair',
            );
          rate = fx.rate;
        } else if (input.rateId !== undefined) {
          throw fieldError('body.rateId', 'not_needed', 'A same-currency settlement takes no rate');
        }
        let net: string | null = null;
        for (const [k, v] of [
          ['gross', input.gross],
          ['fee', input.fee],
        ] as const)
          if (v !== undefined && !fitsScale(parseDecimal(v), cur.minor_units))
            throw fieldError(
              `body.${k}`,
              'scale',
              `${currency} has ${String(cur.minor_units)} decimal places`,
            );
        if (input.gross !== undefined && input.fee !== undefined) {
          const n = sub(parseDecimal(input.gross), parseDecimal(input.fee));
          if (n.units < 0n)
            throw fieldError(
              'body.fee',
              'exceeds_gross',
              'The fee is larger than the amount received',
            );
          net = toFixed(n, cur.minor_units);
        }
        if (input.status === 'RECONCILED' && input.gross !== undefined) {
          const expected = rate === null ? parseDecimal(p.amount) : null;
          if (expected !== null && cmp(parseDecimal(input.gross), expected) !== 0)
            throw fieldError(
              'body.gross',
              'mismatch',
              `The bank amount differs from the payment (${toFixed(expected, p.minor_units)}). Record a discrepancy with a reason instead.`,
            );
        }
        await c.query(
          `INSERT INTO billing.settlements (payment_id, version, status, settlement_date, currency, gross, fee, net,
                  rate, rate_id, reason, actor_id, request_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            paymentId,
            latest + 1,
            input.status,
            input.settlementDate ?? null,
            input.gross === undefined ? null : currency,
            input.gross ?? null,
            input.fee ?? null,
            net,
            rate,
            input.rateId ?? null,
            input.reason === undefined || input.reason === '' ? null : input.reason,
            actor.userId,
            actor.requestId,
          ],
        );
        await audit(c, {
          actorId: actor.userId,
          action: 'payment.settlement_recorded',
          entityType: 'payment',
          entityId: paymentId,
          requestId: actor.requestId,
          summary: { version: latest + 1, status: input.status },
        });
      });
    },
  };
}

export function registerReceiptRoutes(router: Router, deps: { pool: pg.Pool; logger: Logger }) {
  const service = createReceiptService(deps.pool);
  const { logger } = deps;
  const actorOf = (res: Response) => ({
    userId: principalOf(res).userId,
    requestId: requestIdOf(res),
  });

  router.get('/payments/:id/receipt', requirePermission('payment.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const r = await service.getReceipt(id);
    if (r === null) throw new ApiError('NOT_FOUND');
    sendContract(res, logger, dataEnvelope(Receipt), { data: r, requestId: requestIdOf(res) });
  });
  router.post('/payments/:id/receipt', requirePermission('payment.record'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const key = idempotencyKeyOf(req);
    const body = parseRequest(ReceiptInput, 'body', req.body);
    await service.issueReceipt(id, body, key, actorOf(res));
    const r = await service.getReceipt(id);
    if (r === null) throw new ApiError('NOT_FOUND');
    sendContract(res, logger, dataEnvelope(Receipt), { data: r, requestId: requestIdOf(res) }, 201);
  });
  router.get('/payments/:id/settlements', requirePermission('payment.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    sendContract(res, logger, dataEnvelope(z.array(Settlement)), {
      data: await service.settlements(id),
      requestId: requestIdOf(res),
    });
  });
  router.post(
    '/payments/:id/settlements',
    requirePermission('payment.record'),
    async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const body = parseRequest(SettlementInput, 'body', req.body);
      await service.settle(id, body, actorOf(res));
      sendContract(
        res,
        logger,
        dataEnvelope(z.array(Settlement)),
        { data: await service.settlements(id), requestId: requestIdOf(res) },
        201,
      );
    },
  );
}
