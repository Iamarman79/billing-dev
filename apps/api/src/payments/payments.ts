import { convert, fitsScale, parseDecimal, toFixed } from '@billing/billing-engine';
import type { Logger } from '@billing/shared';
import {
  AllocateInput,
  Payment,
  PaymentInput,
  PaymentQuery,
  PaymentSummary,
  ReversePaymentInput,
  dataEnvelope,
  listEnvelope,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { type Db, audit, iso, withTransaction } from '../lib/db.js';
import { idempotencyKeyOf, requestHash, runIdempotent } from '../lib/idempotency.js';
import { localDate } from '../settings/repository.js';

/**
 * Payments ledger, TX-02 (IMP-21; SRS-005 §10 SR-08; BSD-006 §12, §18):
 * - a payment is an immutable entry; allocations and reversals are appended;
 * - lock order: client → payment → invoices (sorted by id), the same for every writer
 *   that changes a client's balance;
 * - over-allocation, wrong client/currency and negative balances are refused here AND by
 *   the database at commit;
 * - a reversal reverses every active allocation in the same transaction, once.
 */
type Input = z.output<typeof PaymentInput>;
interface Actor {
  userId: string;
  requestId: string;
}

const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });
const requestIdOf = (res: Response) => String(res.locals.requestId);
const IdParams = z.strictObject({ id: z.uuid() });

export function createPaymentService(pool: pg.Pool) {
  async function today(c: Db): Promise<string> {
    const tz =
      (await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings')).rows[0]
        ?.timezone ?? 'Asia/Kolkata';
    return localDate(new Date(), tz);
  }

  /** Locks the given invoices (sorted) and checks each allocation fits its balance. */
  async function allocate(
    c: pg.PoolClient,
    payment: { id: string; clientId: string; currency: string; available: bigint; minor: number },
    allocations: readonly { invoiceId: string; amount: string }[],
    effectiveDate: string,
    actor: Actor,
  ): Promise<void> {
    if (allocations.length === 0) return;
    const ids = [...allocations.map((a) => a.invoiceId)].sort();
    await c.query(
      'SELECT 1 FROM billing.invoices WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE',
      [ids],
    );
    const rows = await c.query<{
      invoice_id: string;
      client_id: string;
      currency: string;
      state: string;
      balance: string;
    }>(
      'SELECT invoice_id, client_id, currency, state, balance::text FROM billing.invoice_balances WHERE invoice_id = ANY ($1::uuid[])',
      [ids],
    );
    const byId = new Map(rows.rows.map((r) => [r.invoice_id, r]));
    let total = 0n;
    for (const [i, a] of allocations.entries()) {
      const path = `body.allocations.${String(i)}`;
      const inv = byId.get(a.invoiceId);
      if (inv === undefined)
        throw fieldError(`${path}.invoiceId`, 'not_issued', 'Only issued invoices can be paid');
      if (inv.client_id !== payment.clientId)
        throw fieldError(
          `${path}.invoiceId`,
          'wrong_client',
          'This invoice belongs to another client',
        );
      if (inv.currency !== payment.currency)
        throw fieldError(
          `${path}.invoiceId`,
          'wrong_currency',
          `This invoice is in ${inv.currency}; the payment is in ${payment.currency}`,
        );
      if (inv.state !== 'ISSUED')
        throw fieldError(`${path}.invoiceId`, 'not_issued', 'Only issued invoices can be paid');
      const amt = parseDecimal(a.amount);
      if (!fitsScale(amt, payment.minor))
        throw fieldError(
          `${path}.amount`,
          'scale',
          `${payment.currency} has ${String(payment.minor)} decimal places`,
        );
      const units = parseDecimal(toFixed(amt, payment.minor)).units;
      const balance = parseDecimal(
        toFixed(parseDecimal(inv.balance, { allowNegative: true }), payment.minor),
      ).units;
      if (units > balance)
        throw fieldError(
          `${path}.amount`,
          'exceeds_balance',
          `Only ${toFixed(parseDecimal(inv.balance, { allowNegative: true }), payment.minor)} is due on this invoice`,
        );
      total += units;
    }
    if (total > payment.available)
      throw fieldError(
        'body.allocations',
        'exceeds_payment',
        'The allocations add up to more than the payment has available',
      );
    for (const a of allocations) {
      await c.query(
        `INSERT INTO billing.payment_allocations (payment_id, invoice_id, kind, amount, invoice_amount, effective_date, actor_id, request_id)
         VALUES ($1, $2, 'APPLY', $3, $3, $4, $5, $6)`,
        [payment.id, a.invoiceId, a.amount, effectiveDate, actor.userId, actor.requestId],
      );
    }
  }

  async function lockPayment(c: pg.PoolClient, id: string) {
    const peek = await c.query<{ client_id: string }>(
      'SELECT client_id FROM billing.payments WHERE id = $1',
      [id],
    );
    const clientId = peek.rows[0]?.client_id;
    if (clientId === undefined) throw new ApiError('NOT_FOUND');
    await c.query('SELECT 1 FROM billing.clients WHERE id = $1 FOR UPDATE', [clientId]);
    // Payments are immutable; serialize writers on the payment with an advisory lock.
    await c.query("SELECT pg_advisory_xact_lock(hashtext('billing.payment:' || $1))", [id]);
    const b = (
      await c.query<{
        currency: string;
        amount: string;
        available: string;
        reversed: boolean;
        payment_date: string;
        minor_units: number;
      }>(
        `SELECT b.currency, b.amount::text, b.available::text, b.reversed, p.payment_date::text, cur.minor_units
           FROM billing.payment_balances b JOIN billing.payments p ON p.id = b.payment_id
           JOIN billing.currencies cur ON cur.code = b.currency WHERE b.payment_id = $1`,
        [id],
      )
    ).rows[0];
    if (b === undefined) throw new ApiError('NOT_FOUND');
    return { clientId, ...b };
  }

  async function get(c: Db, id: string): Promise<z.input<typeof Payment>> {
    const p = (
      await c.query<{
        id: string;
        client_id: string;
        client_name: string;
        amount: string;
        currency: string;
        payment_date: string;
        method: z.output<typeof Payment>['method'];
        method_detail: string | null;
        reference: string | null;
        allocated: string;
        available: string;
        reversed: boolean;
        recorded_by: string;
        created_at: Date;
        minor_units: number;
        r_date: string | null;
        r_reason: string | null;
        r_actor: string | null;
      }>(
        `SELECT p.id, p.client_id, c.name AS client_name, p.amount::text, p.currency, p.payment_date::text, p.method,
                p.method_detail, p.reference, b.allocated::text, b.available::text, b.reversed,
                u.display_name AS recorded_by, p.created_at, cur.minor_units,
                r.effective_date::text AS r_date, r.reason AS r_reason, ru.display_name AS r_actor
           FROM billing.payments p
           JOIN billing.clients c ON c.id = p.client_id
           JOIN billing.payment_balances b ON b.payment_id = p.id
           JOIN billing.users u ON u.id = p.recorded_by
           JOIN billing.currencies cur ON cur.code = p.currency
           LEFT JOIN billing.payment_reversals r ON r.payment_id = p.id
           LEFT JOIN billing.users ru ON ru.id = r.actor_id
          WHERE p.id = $1`,
        [id],
      )
    ).rows[0];
    if (p === undefined) throw new ApiError('NOT_FOUND');
    const m = (x: string) => toFixed(parseDecimal(x, { allowNegative: true }), p.minor_units);
    const allocations = await c.query<{
      id: string;
      invoice_id: string;
      number: string | null;
      kind: 'APPLY' | 'DEALLOCATE';
      amount: string;
      effective_date: string;
    }>(
      `SELECT a.id, a.invoice_id, dn.number, a.kind, a.amount::text, a.effective_date::text
         FROM billing.payment_allocations a LEFT JOIN billing.document_numbers dn ON dn.invoice_id = a.invoice_id
        WHERE a.payment_id = $1 ORDER BY a.created_at, a.id`,
      [id],
    );
    const dupes = await c.query<{ id: string; payment_date: string; amount: string }>(
      `SELECT id, payment_date::text, amount::text FROM billing.payments
        WHERE id <> $1 AND client_id = $2 AND method = $3 AND reference IS NOT DISTINCT FROM $4 AND amount = $5::numeric
          AND reference IS NOT NULL AND abs(payment_date - $6::date) <= 7`,
      [p.id, p.client_id, p.method, p.reference, p.amount, p.payment_date],
    );
    return {
      id: p.id,
      client: { id: p.client_id, name: p.client_name },
      amount: m(p.amount),
      currency: p.currency,
      paymentDate: p.payment_date,
      method: p.method,
      methodDetail: p.method_detail,
      reference: p.reference,
      allocated: m(p.allocated),
      available: m(p.available),
      reversed: p.reversed,
      reversal:
        p.r_date === null
          ? null
          : { effectiveDate: p.r_date, reason: p.r_reason ?? '', actor: p.r_actor ?? '' },
      recordedBy: p.recorded_by,
      createdAt: iso(p.created_at) ?? '',
      allocations: allocations.rows.map((a) => ({
        id: a.id,
        invoiceId: a.invoice_id,
        invoiceNumber: a.number,
        kind: a.kind,
        amount: m(a.amount),
        effectiveDate: a.effective_date,
      })),
      possibleDuplicates: dupes.rows.map((d) => ({
        id: d.id,
        paymentDate: d.payment_date,
        amount: m(d.amount),
      })),
    };
  }

  return {
    get: (id: string) => get(pool, id),

    /** Records a payment (and optional allocations) idempotently. */
    async record(input: Input, key: string, actor: Actor) {
      return withTransaction(pool, async (c) => {
        const r = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'payment.record',
            key,
            hash: requestHash({ route: 'POST /payments', body: input }),
          },
          async () => {
            const client = await c.query<{ archived: boolean }>(
              'SELECT archived_at IS NOT NULL AS archived FROM billing.clients WHERE id = $1 FOR UPDATE',
              [input.clientId],
            );
            if (client.rows[0] === undefined)
              throw fieldError('body.clientId', 'not_found', 'This client does not exist');
            const cur = (
              await c.query<{ minor_units: number; enabled: boolean }>(
                'SELECT minor_units, enabled FROM billing.currencies WHERE code = $1',
                [input.currency],
              )
            ).rows[0];
            if (cur === undefined || !cur.enabled)
              throw fieldError('body.currency', 'not_enabled', 'This currency is not enabled');
            if (!fitsScale(parseDecimal(input.amount), cur.minor_units))
              throw fieldError(
                'body.amount',
                'scale',
                `${input.currency} has ${String(cur.minor_units)} decimal places`,
              );
            if (input.paymentDate > (await today(c)))
              throw fieldError(
                'body.paymentDate',
                'future',
                'A payment cannot be dated in the future',
              );
            // Reporting value: base currency rate 1; otherwise an approved reporting rate.
            const base =
              (
                await c.query<{ base_currency: string }>(
                  'SELECT base_currency FROM billing.company_settings',
                )
              ).rows[0]?.base_currency ?? 'INR';
            let rateId: string | null = null;
            let rate = '1';
            if (input.currency !== base) {
              if (input.reportingRateId === undefined)
                throw fieldError(
                  'body.reportingRateId',
                  'required',
                  `Choose the ${base} rate for this ${input.currency} payment`,
                );
              const fx = (
                await c.query<{
                  rate: string;
                  from_currency: string;
                  to_currency: string;
                  purpose: string;
                  rate_date: string;
                }>(
                  'SELECT rate::text, from_currency, to_currency, purpose, rate_date::text FROM billing.exchange_rates WHERE id = $1',
                  [input.reportingRateId],
                )
              ).rows[0];
              if (
                fx === undefined ||
                fx.from_currency !== input.currency ||
                fx.to_currency !== base ||
                fx.purpose !== 'REPORTING' ||
                fx.rate_date > input.paymentDate
              )
                throw fieldError(
                  'body.reportingRateId',
                  'invalid',
                  `Use a reporting rate of ${base} per 1 ${input.currency}, dated on or before the payment`,
                );
              rateId = input.reportingRateId;
              rate = fx.rate;
            }
            const baseMinor =
              (
                await c.query<{ minor_units: number }>(
                  'SELECT minor_units FROM billing.currencies WHERE code = $1',
                  [base],
                )
              ).rows[0]?.minor_units ?? 2;
            const ins = await c.query<{ id: string }>(
              `INSERT INTO billing.payments (client_id, amount, currency, payment_date, method, method_detail, reference,
                      recorded_by, reporting_rate_id, reporting_rate, reporting_amount, request_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
              [
                input.clientId,
                input.amount,
                input.currency,
                input.paymentDate,
                input.method,
                input.methodDetail ?? null,
                input.reference ?? null,
                actor.userId,
                rateId,
                rate,
                convert(input.amount, rate, baseMinor),
                actor.requestId,
              ],
            );
            const id = ins.rows[0]?.id ?? '';
            await allocate(
              c,
              {
                id,
                clientId: input.clientId,
                currency: input.currency,
                available: parseDecimal(toFixed(parseDecimal(input.amount), cur.minor_units)).units,
                minor: cur.minor_units,
              },
              input.allocations,
              input.paymentDate,
              actor,
            );
            await audit(c, {
              actorId: actor.userId,
              action: 'payment.recorded',
              entityType: 'payment',
              entityId: id,
              requestId: actor.requestId,
              summary: {
                amount: input.amount,
                currency: input.currency,
                method: input.method,
                allocations: input.allocations.length,
              },
            });
            return { status: 201, body: { id }, resourceId: id };
          },
        );
        return r.resourceId ?? '';
      });
    },

    /** Applies the unapplied part of a payment to more invoices. */
    async allocateMore(
      id: string,
      allocations: readonly { invoiceId: string; amount: string }[],
      actor: Actor,
    ) {
      await withTransaction(pool, async (c) => {
        const p = await lockPayment(c, id);
        if (p.reversed) throw fieldError('body', 'reversed', 'This payment was reversed');
        const available = parseDecimal(
          toFixed(parseDecimal(p.available, { allowNegative: true }), p.minor_units),
        ).units;
        const eff = (await today(c)) < p.payment_date ? p.payment_date : await today(c);
        await allocate(
          c,
          { id, clientId: p.clientId, currency: p.currency, available, minor: p.minor_units },
          allocations,
          eff,
          actor,
        );
        await audit(c, {
          actorId: actor.userId,
          action: 'payment.allocated',
          entityType: 'payment',
          entityId: id,
          requestId: actor.requestId,
          summary: { allocations: allocations.length },
        });
      });
    },

    /** Full reversal (once): every active allocation is deallocated in the same commit. */
    async reverse(
      id: string,
      input: z.output<typeof ReversePaymentInput>,
      key: string,
      actor: Actor,
    ) {
      await withTransaction(pool, async (c) => {
        await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'payment.reverse',
            key,
            hash: requestHash({ route: 'POST /payments/:id/reverse', resourceId: id, body: input }),
          },
          async () => {
            const p = await lockPayment(c, id);
            if (p.reversed)
              throw fieldError(
                'body',
                'already_reversed',
                'This payment has already been reversed',
              );
            const eff = input.effectiveDate ?? (await today(c));
            if (eff < p.payment_date)
              throw fieldError(
                'body.effectiveDate',
                'too_early',
                'The reversal cannot be dated before the payment',
              );
            const active = await c.query<{ id: string; invoice_id: string; amount: string }>(
              `SELECT a.id, a.invoice_id, a.amount::text FROM billing.payment_allocations a
                WHERE a.payment_id = $1 AND a.kind = 'APPLY'
                  AND NOT EXISTS (SELECT 1 FROM billing.payment_allocations d WHERE d.reverses_id = a.id)
                ORDER BY a.invoice_id`,
              [id],
            );
            const invoices = [...new Set(active.rows.map((a) => a.invoice_id))].sort();
            if (invoices.length > 0)
              await c.query(
                'SELECT 1 FROM billing.invoices WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE',
                [invoices],
              );
            for (const a of active.rows) {
              await c.query(
                `INSERT INTO billing.payment_allocations (payment_id, invoice_id, kind, reverses_id, amount, invoice_amount, effective_date, actor_id, request_id)
                 VALUES ($1, $2, 'DEALLOCATE', $3, $4, $4, $5, $6, $7)`,
                [id, a.invoice_id, a.id, a.amount, eff, actor.userId, actor.requestId],
              );
            }
            await c.query(
              `INSERT INTO billing.payment_reversals (payment_id, amount, effective_date, reason, actor_id, request_id) VALUES ($1, $2, $3, $4, $5, $6)`,
              [id, p.amount, eff, input.reason, actor.userId, actor.requestId],
            );
            // A settlement recorded for this payment no longer stands (BSD-006: "reversal
            // appends invalidation"); its history is kept.
            await c.query(
              `INSERT INTO billing.settlements (payment_id, version, status, reason, actor_id, request_id)
               SELECT $1, s.version + 1, 'INVALIDATED', $2, $3, $4
                 FROM billing.settlements s
                WHERE s.payment_id = $1 AND s.status <> 'INVALIDATED'
                  AND s.version = (SELECT max(version) FROM billing.settlements WHERE payment_id = $1)`,
              [
                id,
                `Payment reversed: ${input.reason}`.slice(0, 500),
                actor.userId,
                actor.requestId,
              ],
            );
            await audit(c, {
              actorId: actor.userId,
              action: 'payment.reversed',
              entityType: 'payment',
              entityId: id,
              requestId: actor.requestId,
              summary: { deallocated: active.rows.length },
            });
            return { status: 200, body: { id }, resourceId: id };
          },
        );
      });
    },

    async list(q: { clientId?: string; limit: number; after?: [string, string] }) {
      const r = await pool.query<{
        id: string;
        client_name: string;
        amount: string;
        currency: string;
        payment_date: string;
        method: z.output<typeof PaymentSummary>['method'];
        reference: string | null;
        available: string;
        reversed: boolean;
        minor_units: number;
        key: string;
      }>(
        `SELECT p.id, c.name AS client_name, p.amount::text, p.currency, p.payment_date::text, p.method, p.reference,
                b.available::text, b.reversed, cur.minor_units,
                to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS key
           FROM billing.payments p JOIN billing.clients c ON c.id = p.client_id
           JOIN billing.payment_balances b ON b.payment_id = p.id JOIN billing.currencies cur ON cur.code = p.currency
          WHERE ($1::uuid IS NULL OR p.client_id = $1)
            AND ($2::text IS NULL OR (to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), p.id::text) < ($2, $3))
          ORDER BY p.created_at DESC, p.id DESC LIMIT $4`,
        [q.clientId ?? null, q.after?.[0] ?? null, q.after?.[1] ?? null, q.limit + 1],
      );
      const rows = r.rows.slice(0, q.limit);
      const last = rows.at(-1);
      const m = (x: string, n: number) => toFixed(parseDecimal(x, { allowNegative: true }), n);
      return {
        rows: rows.map((x) => ({
          id: x.id,
          clientName: x.client_name,
          amount: m(x.amount, x.minor_units),
          currency: x.currency,
          paymentDate: x.payment_date,
          method: x.method,
          reference: x.reference,
          available: m(x.available, x.minor_units),
          reversed: x.reversed,
        })),
        next:
          r.rows.length > q.limit && last !== undefined
            ? ([last.key, last.id] as [string, string])
            : null,
      };
    },
  };
}

export function registerPaymentRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger; cursorSecret: string },
) {
  const service = createPaymentService(deps.pool);
  const { logger, cursorSecret } = deps;
  const actorOf = (res: Response) => ({
    userId: principalOf(res).userId,
    requestId: requestIdOf(res),
  });
  const send = (res: Response, data: z.input<typeof Payment>, status = 200) => {
    sendContract(res, logger, dataEnvelope(Payment), { data, requestId: requestIdOf(res) }, status);
  };

  router.get('/payments', requirePermission('payment.read'), async (req, res) => {
    const q = parseRequest(PaymentQuery, 'query', req.query);
    const limit = q.limit === undefined ? PAGE_LIMIT_DEFAULT : Number(q.limit);
    if (limit < 1 || limit > PAGE_LIMIT_MAX)
      throw fieldError('query.limit', 'too_big', `Must be between 1 and ${String(PAGE_LIMIT_MAX)}`);
    const filters = { clientId: q.clientId ?? '' };
    let after: [string, string] | undefined;
    if (q.cursor !== undefined) {
      const [k, i] = decodeCursor(q.cursor, filters, cursorSecret).after;
      if (typeof k !== 'string' || typeof i !== 'string') throw new ApiError('VALIDATION_FAILED');
      after = [k, i];
    }
    const result = await service.list({
      ...(q.clientId === undefined ? {} : { clientId: q.clientId }),
      limit,
      ...(after === undefined ? {} : { after }),
    });
    sendContract(res, logger, listEnvelope(PaymentSummary), {
      data: result.rows,
      nextCursor:
        result.next === null ? null : encodeCursor({ after: result.next }, filters, cursorSecret),
      requestId: requestIdOf(res),
    });
  });
  router.post('/payments', requirePermission('payment.record'), async (req, res) => {
    const key = idempotencyKeyOf(req);
    const body = parseRequest(PaymentInput, 'body', req.body);
    const id = await service.record(body, key, actorOf(res));
    send(res, await service.get(id), 201);
  });
  router.get('/payments/:id', requirePermission('payment.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, await service.get(id));
  });
  router.post(
    '/payments/:id/allocations',
    requirePermission('payment.record'),
    async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const body = parseRequest(AllocateInput, 'body', req.body);
      await service.allocateMore(id, body.allocations, actorOf(res));
      send(res, await service.get(id));
    },
  );
  router.post('/payments/:id/reverse', requirePermission('payment.reverse'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const key = idempotencyKeyOf(req);
    const body = parseRequest(ReversePaymentInput, 'body', req.body);
    await service.reverse(id, body, key, actorOf(res));
    send(res, await service.get(id));
  });
}
