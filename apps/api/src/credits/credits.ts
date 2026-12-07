import { createHash } from 'node:crypto';
import {
  CREDIT_CALC_VERSION,
  type CreditLineResult,
  type CreditableLine,
  add,
  cmp,
  creditLine,
  parseDecimal,
  remainingOf,
  toFixed,
} from '@billing/billing-engine';
import type { Logger } from '@billing/shared';
import {
  CreditNote,
  CreditNoteCommand,
  CreditNoteInput,
  CreditNoteQuery,
  CreditNoteSummary,
  CreditNoteUpdate,
  Creditable,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  dataEnvelope,
  documentNumberProblem,
  formatDocumentNumber,
  listEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { type Db, assertRevision, audit, iso, withTransaction } from '../lib/db.js';
import { canonicalJson, idempotencyKeyOf, requestHash, runIdempotent } from '../lib/idempotency.js';
import { financialYearOf, localDate } from '../settings/repository.js';

/**
 * Credit notes, TX-03 (IMP-26; SRS-005 SR-12.1–2; BSD-006 §12, §18).
 *
 * - Lock order: client → original invoice → credit note → sequence (as TX-01/02).
 * - A credit reduces lines of ONE issued invoice; caps per line and per tax component
 *   across all issued credits, checked here and again by the database at commit.
 * - Maker-checker: whoever prepared a credit note never approves it.
 * - On issue the credit is applied to the original invoice up to its outstanding balance;
 *   any remainder stays visible as unapplied client credit (no refunds, no transfers:
 *   pending finance policy D02).
 * - E-invoicing registrations: statutory registration of credit notes is not built, so
 *   issuing is refused (conditional IRP gate).
 */
const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });
const requestIdOf = (res: Response) => String(res.locals.requestId);
const IdParams = z.strictObject({ id: z.uuid() });

interface Actor {
  userId: string;
  requestId: string;
  /** Administrators may approve credit notes they prepared (owner decision 2026-12-07). */
  selfApprove?: boolean;
}
type LineInput = z.output<typeof CreditNoteInput>['lines'][number];
interface OriginalLine extends CreditableLine {
  invoiceItemId: string;
  position: number;
  description: string | null;
  sacHsn: string | null;
  taxRows: { id: string; code: string; rate: string; amount: string }[];
}

export const CREDIT_SNAPSHOT_SCHEMA_VERSION = 1;

export function createCreditService(pool: pg.Pool) {
  async function today(c: Db): Promise<string> {
    const tz =
      (await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings')).rows[0]
        ?.timezone ?? 'Asia/Kolkata';
    return localDate(new Date(), tz);
  }

  /** Original lines with what issued (and statutory-pending) credits already took. */
  async function originalLines(c: Db, invoiceId: string): Promise<OriginalLine[]> {
    const items = await c.query<{
      id: string;
      position: number;
      description: string | null;
      sac_hsn: string | null;
      quantity: string | null;
      taxable: string;
      credited_quantity: string;
      credited_taxable: string;
    }>(
      `SELECT ii.id, ii.position, coalesce(ii.description, s.name) AS description, ii.sac_hsn,
              ii.quantity::text, coalesce(ii.taxable, 0)::text AS taxable,
              coalesce(sum(ci.quantity), 0)::text AS credited_quantity,
              coalesce(sum(ci.taxable), 0)::text AS credited_taxable
         FROM billing.invoice_items ii
         LEFT JOIN billing.services s ON s.id = ii.service_id
         LEFT JOIN billing.credit_note_items ci ON ci.invoice_item_id = ii.id
               AND EXISTS (SELECT 1 FROM billing.credit_notes cn WHERE cn.id = ci.credit_note_id
                            AND cn.state IN ('ISSUED', 'STATUTORY_PENDING'))
        WHERE ii.invoice_id = $1
        GROUP BY ii.id, s.name
        ORDER BY ii.position`,
      [invoiceId],
    );
    const taxes = await c.query<{
      id: string;
      invoice_item_id: string;
      code: string;
      rate: string;
      amount: string;
      credited: string;
    }>(
      `SELECT it.id, it.invoice_item_id, it.code, it.rate::text, it.amount::text,
              coalesce(sum(ct.amount) FILTER (WHERE cn.state IN ('ISSUED', 'STATUTORY_PENDING')), 0)::text AS credited
         FROM billing.invoice_taxes it
         JOIN billing.invoice_items ii ON ii.id = it.invoice_item_id AND ii.invoice_id = $1
         LEFT JOIN billing.credit_note_taxes ct ON ct.invoice_tax_id = it.id
         LEFT JOIN billing.credit_note_items ci ON ci.id = ct.credit_note_item_id
         LEFT JOIN billing.credit_notes cn ON cn.id = ci.credit_note_id
        GROUP BY it.id
        ORDER BY it.invoice_item_id, it.ordinal`,
      [invoiceId],
    );
    return items.rows.map((i) => {
      const rows = taxes.rows.filter((t) => t.invoice_item_id === i.id);
      return {
        invoiceItemId: i.id,
        position: i.position,
        description: i.description,
        sacHsn: i.sac_hsn,
        quantity: i.quantity,
        taxable: i.taxable,
        creditedQuantity: i.credited_quantity,
        creditedTaxable: i.credited_taxable,
        taxes: rows.map((t) => ({ id: t.id, amount: t.amount })),
        creditedTaxes: Object.fromEntries(rows.map((t) => [t.id, t.credited])),
        taxRows: rows.map((t) => ({ id: t.id, code: t.code, rate: t.rate, amount: t.amount })),
      };
    });
  }

  /** Computes every requested line, or throws field errors pointing at each problem. */
  function compute(
    lines: readonly LineInput[],
    originals: readonly OriginalLine[],
    minor: number,
  ): { line: OriginalLine; result: CreditLineResult }[] {
    const fields: { path: string; code: string; message: string }[] = [];
    const out: { line: OriginalLine; result: CreditLineResult }[] = [];
    lines.forEach((l, i) => {
      const line = originals.find((o) => o.invoiceItemId === l.invoiceItemId);
      if (line === undefined) {
        fields.push({
          path: `body.lines.${String(i)}.invoiceItemId`,
          code: 'not_found',
          message: 'This is not a line of the original invoice',
        });
        return;
      }
      const r = creditLine(
        line,
        l.quantity === undefined ? { taxable: l.taxable ?? '0' } : { quantity: l.quantity },
        minor,
      );
      if (!r.ok) {
        fields.push({
          path: `body.lines.${String(i)}.${l.quantity === undefined ? 'taxable' : 'quantity'}`,
          code: r.problem.code,
          message: r.problem.message,
        });
        return;
      }
      out.push({ line, result: r.value });
    });
    if (fields.length > 0) throw new ApiError('VALIDATION_FAILED', { fields });
    return out;
  }

  /** Client → invoice locks; the invoice must be issued. */
  async function lockInvoice(c: pg.PoolClient, invoiceId: string) {
    const peek = (
      await c.query<{ client_id: string }>('SELECT client_id FROM billing.invoices WHERE id = $1', [
        invoiceId,
      ])
    ).rows[0];
    if (peek === undefined)
      throw fieldError('body.invoiceId', 'not_found', 'This invoice does not exist');
    await c.query('SELECT 1 FROM billing.clients WHERE id = $1 FOR UPDATE', [peek.client_id]);
    const inv = (
      await c.query<{
        state: string;
        client_id: string;
        registration_id: string;
        currency: string;
        minor_units: number;
        einvoicing: boolean;
      }>(
        `SELECT i.state, i.client_id, i.registration_id, i.currency, cur.minor_units,
                r.einvoicing_required AS einvoicing
           FROM billing.invoices i
           JOIN billing.currencies cur ON cur.code = i.currency
           JOIN billing.tax_registrations r ON r.id = i.registration_id
          WHERE i.id = $1 FOR UPDATE OF i`,
        [invoiceId],
      )
    ).rows[0];
    if (inv === undefined) throw new ApiError('NOT_FOUND');
    if (inv.state !== 'ISSUED')
      throw fieldError('body.invoiceId', 'not_issued', 'Only an issued invoice can be credited');
    return inv;
  }

  async function lockNote(c: pg.PoolClient, id: string) {
    const peek = (
      await c.query<{ invoice_id: string }>(
        'SELECT invoice_id FROM billing.credit_notes WHERE id = $1',
        [id],
      )
    ).rows[0];
    if (peek === undefined) throw new ApiError('NOT_FOUND');
    const inv = await lockInvoice(c, peek.invoice_id).catch((error: unknown) => {
      // The original was cancelled or is otherwise no longer creditable.
      if (error instanceof ApiError)
        throw fieldError('body', 'original_not_issued', 'The original invoice is no longer issued');
      throw error;
    });
    const note = (
      await c.query<{
        state: string;
        revision: number;
        created_by: string;
        approved_revision: number | null;
        invoice_id: string;
        total: string;
      }>(
        `SELECT state, revision, created_by, approved_revision, invoice_id, total::text
           FROM billing.credit_notes WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (note === undefined) throw new ApiError('NOT_FOUND');
    return { inv, note };
  }

  async function writeLines(
    c: pg.PoolClient,
    noteId: string,
    computed: readonly { line: OriginalLine; result: CreditLineResult }[],
    minor: number,
  ) {
    await c.query(
      `DELETE FROM billing.credit_note_taxes WHERE credit_note_item_id IN
         (SELECT id FROM billing.credit_note_items WHERE credit_note_id = $1)`,
      [noteId],
    );
    await c.query('DELETE FROM billing.credit_note_items WHERE credit_note_id = $1', [noteId]);
    let taxable = parseDecimal('0');
    let taxTotal = parseDecimal('0');
    for (const { line, result } of computed) {
      const item = await c.query<{ id: string }>(
        `INSERT INTO billing.credit_note_items (credit_note_id, invoice_item_id, quantity, taxable, tax_total, total)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          noteId,
          line.invoiceItemId,
          result.quantity,
          result.taxable,
          result.taxTotal,
          result.total,
        ],
      );
      for (const t of result.taxes) {
        const row = line.taxRows.find((r) => r.id === t.id);
        if (row === undefined) continue;
        await c.query(
          `INSERT INTO billing.credit_note_taxes (credit_note_item_id, invoice_tax_id, code, rate, amount)
           VALUES ($1, $2, $3, $4, $5)`,
          [item.rows[0]?.id, t.id, row.code, row.rate, t.amount],
        );
      }
      taxable = add(taxable, parseDecimal(result.taxable));
      taxTotal = add(taxTotal, parseDecimal(result.taxTotal));
    }
    await c.query(
      'UPDATE billing.credit_notes SET taxable = $2, tax_total = $3, total = $4 WHERE id = $1',
      [
        noteId,
        toFixed(taxable, minor),
        toFixed(taxTotal, minor),
        toFixed(add(taxable, taxTotal), minor),
      ],
    );
  }

  /** Lines as stored, to compare with a fresh computation at issue. */
  async function storedLines(c: Db, noteId: string) {
    return (
      await c.query<{ invoice_item_id: string; quantity: string | null; taxable: string }>(
        `SELECT invoice_item_id, quantity::text, taxable::text FROM billing.credit_note_items
          WHERE credit_note_id = $1 ORDER BY invoice_item_id`,
        [noteId],
      )
    ).rows;
  }

  async function get(c: Db, id: string): Promise<z.input<typeof CreditNote>> {
    const n = (
      await c.query<{
        id: string;
        invoice_id: string;
        invoice_number: string | null;
        client_id: string;
        client_name: string;
        currency: string;
        minor_units: number;
        state: z.output<typeof CreditNote>['state'];
        revision: number;
        reason: string;
        number: string | null;
        issue_date: string | null;
        taxable: string;
        tax_total: string;
        total: string;
        applied: string;
        unapplied: string;
        created_by: string;
        created_by_name: string;
        approved_by: string | null;
        approved_by_name: string | null;
        issued_at: Date | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT cn.id, cn.invoice_id, idn.number AS invoice_number, cn.client_id, cl.name AS client_name,
                cn.currency, cur.minor_units, cn.state, cn.revision, cn.reason, dn.number, cn.issue_date::text,
                cn.taxable::text, cn.tax_total::text, cn.total::text, b.applied::text, b.unapplied::text,
                cn.created_by, cu.display_name AS created_by_name, cn.approved_by, au.display_name AS approved_by_name,
                cn.issued_at, cn.created_at, cn.updated_at
           FROM billing.credit_notes cn
           JOIN billing.clients cl ON cl.id = cn.client_id
           JOIN billing.currencies cur ON cur.code = cn.currency
           JOIN billing.credit_note_balances b ON b.credit_note_id = cn.id
           JOIN billing.users cu ON cu.id = cn.created_by
           LEFT JOIN billing.users au ON au.id = cn.approved_by
           LEFT JOIN billing.document_numbers dn ON dn.credit_note_id = cn.id
           LEFT JOIN billing.document_numbers idn ON idn.invoice_id = cn.invoice_id
          WHERE cn.id = $1`,
        [id],
      )
    ).rows[0];
    if (n === undefined) throw new ApiError('NOT_FOUND');
    const m = (x: string) => toFixed(parseDecimal(x, { allowNegative: true }), n.minor_units);
    const items = await c.query<{
      id: string;
      invoice_item_id: string;
      position: number;
      description: string | null;
      quantity: string | null;
      taxable: string;
      tax_total: string;
      total: string;
    }>(
      `SELECT ci.id, ci.invoice_item_id, ii.position, coalesce(ii.description, s.name) AS description,
              ci.quantity::text, ci.taxable::text, ci.tax_total::text, ci.total::text
         FROM billing.credit_note_items ci
         JOIN billing.invoice_items ii ON ii.id = ci.invoice_item_id
         LEFT JOIN billing.services s ON s.id = ii.service_id
        WHERE ci.credit_note_id = $1 ORDER BY ii.position`,
      [id],
    );
    const taxes = await c.query<{
      credit_note_item_id: string;
      code: string;
      rate: string;
      amount: string;
    }>(
      `SELECT ct.credit_note_item_id, ct.code, ct.rate::text, ct.amount::text
         FROM billing.credit_note_taxes ct JOIN billing.credit_note_items ci ON ci.id = ct.credit_note_item_id
         JOIN billing.invoice_taxes it ON it.id = ct.invoice_tax_id
        WHERE ci.credit_note_id = $1 ORDER BY it.ordinal`,
      [id],
    );
    const qty = (q: string | null) =>
      q === null ? null : toFixed(parseDecimal(q), 6).replace(/\.?0+$/, '');
    const rate = (r: string) => toFixed(parseDecimal(r), 6).replace(/\.?0+$/, '');
    return {
      id: n.id,
      invoice: { id: n.invoice_id, number: n.invoice_number },
      client: { id: n.client_id, name: n.client_name },
      currency: n.currency,
      state: n.state,
      revision: n.revision,
      reason: n.reason,
      number: n.number,
      issueDate: n.issue_date,
      taxable: m(n.taxable),
      taxTotal: m(n.tax_total),
      total: m(n.total),
      applied: m(n.applied),
      unapplied: m(n.unapplied),
      createdBy: { id: n.created_by, name: n.created_by_name },
      approvedBy:
        n.approved_by === null ? null : { id: n.approved_by, name: n.approved_by_name ?? '' },
      issuedAt: iso(n.issued_at),
      lines: items.rows.map((i) => ({
        id: i.id,
        invoiceItemId: i.invoice_item_id,
        position: i.position,
        description: i.description,
        quantity: qty(i.quantity),
        taxable: m(i.taxable),
        taxTotal: m(i.tax_total),
        total: m(i.total),
        taxes: taxes.rows
          .filter((t) => t.credit_note_item_id === i.id)
          .map((t) => ({ code: t.code, rate: rate(t.rate), amount: m(t.amount) })),
      })),
      createdAt: iso(n.created_at) ?? '',
      updatedAt: iso(n.updated_at) ?? '',
    };
  }

  return {
    get: (id: string) => get(pool, id),

    async creditable(invoiceId: string): Promise<z.input<typeof Creditable>> {
      const inv = (
        await pool.query<{ currency: string; minor_units: number }>(
          `SELECT i.currency, cur.minor_units FROM billing.invoices i
             JOIN billing.currencies cur ON cur.code = i.currency WHERE i.id = $1`,
          [invoiceId],
        )
      ).rows[0];
      if (inv === undefined) throw new ApiError('NOT_FOUND');
      const minor = inv.minor_units;
      const m = (x: string) => toFixed(parseDecimal(x), minor);
      return {
        invoiceId,
        currency: inv.currency,
        lines: (await originalLines(pool, invoiceId)).map((l) => {
          const rem = remainingOf(l, minor);
          return {
            invoiceItemId: l.invoiceItemId,
            position: l.position,
            description: l.description,
            quantity:
              l.quantity === null
                ? null
                : toFixed(parseDecimal(l.quantity), 6).replace(/\.?0+$/, ''),
            taxable: m(l.taxable),
            remainingQuantity: rem.quantity === null ? null : rem.quantity.replace(/\.?0+$/, ''),
            remainingTaxable: rem.taxable,
            taxes: l.taxRows.map((t) => ({
              code: t.code,
              rate: toFixed(parseDecimal(t.rate), 6).replace(/\.?0+$/, ''),
              amount: m(t.amount),
              remaining: rem.taxes.find((r) => r.id === t.id)?.amount ?? '0',
            })),
          };
        }),
      };
    },

    async list(q: { invoiceId?: string; limit: number; after?: [string, string] }) {
      const rows = await pool.query<{
        id: string;
        number: string | null;
        invoice_id: string;
        invoice_number: string | null;
        client_name: string;
        currency: string;
        minor_units: number;
        state: z.output<typeof CreditNoteSummary>['state'];
        total: string;
        unapplied: string;
        updated_at: Date;
        k: string;
      }>(
        `SELECT cn.id, dn.number, cn.invoice_id, idn.number AS invoice_number, cl.name AS client_name, cn.currency,
                cur.minor_units, cn.state, cn.total::text, b.unapplied::text, cn.updated_at,
                to_char(cn.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS k
           FROM billing.credit_notes cn
           JOIN billing.clients cl ON cl.id = cn.client_id
           JOIN billing.currencies cur ON cur.code = cn.currency
           JOIN billing.credit_note_balances b ON b.credit_note_id = cn.id
           LEFT JOIN billing.document_numbers dn ON dn.credit_note_id = cn.id
           LEFT JOIN billing.document_numbers idn ON idn.invoice_id = cn.invoice_id
          WHERE ($1::uuid IS NULL OR cn.invoice_id = $1)
            AND ($2::text IS NULL OR (to_char(cn.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), cn.id::text) < ($2, $3))
          ORDER BY cn.created_at DESC, cn.id DESC
          LIMIT $4`,
        [q.invoiceId ?? null, q.after?.[0] ?? null, q.after?.[1] ?? null, q.limit + 1],
      );
      const page = rows.rows.slice(0, q.limit);
      const last = page.at(-1);
      return {
        rows: page.map((r) => ({
          id: r.id,
          number: r.number,
          invoiceId: r.invoice_id,
          invoiceNumber: r.invoice_number,
          clientName: r.client_name,
          currency: r.currency,
          state: r.state,
          total: toFixed(parseDecimal(r.total), r.minor_units),
          unapplied: toFixed(parseDecimal(r.unapplied, { allowNegative: true }), r.minor_units),
          updatedAt: iso(r.updated_at) ?? '',
        })),
        next:
          rows.rows.length > q.limit && last !== undefined
            ? ([last.k, last.id] as [string, string])
            : null,
      };
    },

    /** Drafts a credit note against an issued invoice (idempotent). */
    async create(input: z.output<typeof CreditNoteInput>, key: string, actor: Actor) {
      return withTransaction(pool, async (c) => {
        const r = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'credit_note.create',
            key,
            hash: requestHash({ route: 'POST /credit-notes', body: input }),
          },
          async () => {
            const inv = await lockInvoice(c, input.invoiceId);
            const computed = compute(
              input.lines,
              await originalLines(c, input.invoiceId),
              inv.minor_units,
            );
            const ins = await c.query<{ id: string }>(
              `INSERT INTO billing.credit_notes (invoice_id, client_id, registration_id, currency, reason, created_by)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [
                input.invoiceId,
                inv.client_id,
                inv.registration_id,
                inv.currency,
                input.reason,
                actor.userId,
              ],
            );
            const id = ins.rows[0]?.id ?? '';
            await writeLines(c, id, computed, inv.minor_units);
            await audit(c, {
              actorId: actor.userId,
              action: 'credit.drafted',
              entityType: 'credit_note',
              entityId: id,
              requestId: actor.requestId,
              summary: { invoiceId: input.invoiceId, lines: computed.length },
            });
            return { status: 201, body: { id }, resourceId: id };
          },
        );
        return r.resourceId ?? '';
      });
    },

    /** Edits a draft (or an approved one, which returns to draft and needs approval again). */
    async update(id: string, input: z.output<typeof CreditNoteUpdate>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const { inv, note } = await lockNote(c, id);
        if (note.state !== 'DRAFT' && note.state !== 'APPROVED')
          throw fieldError('body', 'not_editable', 'An issued credit note cannot be changed');
        assertRevision(note.revision, input.expectedRevision);
        await c.query(
          `UPDATE billing.credit_notes
              SET state = 'DRAFT', revision = revision + 1, reason = coalesce($2, reason),
                  approved_by = NULL, approved_revision = NULL, approved_at = NULL
            WHERE id = $1`,
          [id, input.reason ?? null],
        );
        if (input.lines !== undefined) {
          const computed = compute(
            input.lines,
            await originalLines(c, note.invoice_id),
            inv.minor_units,
          );
          await writeLines(c, id, computed, inv.minor_units);
        }
        await audit(c, {
          actorId: actor.userId,
          action: 'credit.updated',
          entityType: 'credit_note',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: note.revision + 1, reopened: note.state === 'APPROVED' },
        });
      });
    },

    /** Maker-checker approval of an exact revision. */
    async approve(id: string, input: z.output<typeof CreditNoteCommand>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const { note } = await lockNote(c, id);
        if (note.state !== 'DRAFT')
          throw fieldError('body', 'not_draft', 'Only a draft credit note can be approved');
        assertRevision(note.revision, input.expectedRevision);
        if (note.created_by === actor.userId && actor.selfApprove !== true)
          throw new ApiError('FORBIDDEN', {
            message: 'You prepared this credit note, so an administrator must approve it.',
          });
        await c.query(
          `UPDATE billing.credit_notes SET state = 'APPROVED', approved_by = $2, approved_revision = revision,
                  approved_at = now() WHERE id = $1`,
          [id, actor.userId],
        );
        await audit(c, {
          actorId: actor.userId,
          action: 'credit.approved',
          entityType: 'credit_note',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: note.revision },
        });
      });
    },

    /** TX-03: number, snapshot and application to the original invoice, atomically. */
    async issue(id: string, input: z.output<typeof CreditNoteCommand>, key: string, actor: Actor) {
      await withTransaction(pool, async (c) => {
        await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'credit_note.issue',
            key,
            hash: requestHash({
              route: 'POST /credit-notes/:id/issue',
              resourceId: id,
              body: input,
            }),
          },
          async () => {
            const { inv, note } = await lockNote(c, id);
            if (note.state !== 'APPROVED')
              throw fieldError(
                'body',
                'not_approved',
                'Only an approved credit note can be issued',
              );
            assertRevision(note.revision, input.expectedRevision);
            if (inv.einvoicing)
              throw fieldError(
                'body',
                'statutory_not_available',
                'This registration requires e-invoicing. Registering credit notes with the IRP is not available yet, so it cannot be issued.',
              );
            // Re-check against credits issued since approval: the stored lines must still be
            // exactly what the calculation gives now, or the preparer edits and re-approves.
            const stored = await storedLines(c, id);
            const originals = await originalLines(c, note.invoice_id);
            const fresh = compute(
              stored.map((s) =>
                s.quantity === null
                  ? { invoiceItemId: s.invoice_item_id, taxable: s.taxable }
                  : { invoiceItemId: s.invoice_item_id, quantity: s.quantity },
              ),
              originals,
              inv.minor_units,
            );
            const unchanged = stored.every((s) => {
              const f = fresh.find((x) => x.line.invoiceItemId === s.invoice_item_id);
              return (
                f !== undefined &&
                cmp(parseDecimal(f.result.taxable), parseDecimal(s.taxable)) === 0
              );
            });
            if (!unchanged)
              throw fieldError(
                'body',
                'stale',
                'Other credits were issued for this invoice since this was approved. Edit it and approve again.',
              );

            const issueDate = await today(c);
            const fy = financialYearOf(issueDate);
            const sq = (
              await c.query<{ id: string; prefix: string; padding: number; next_value: string }>(
                `SELECT id, prefix, padding, next_value::text FROM billing.invoice_sequences
                  WHERE registration_id = $1 AND document_type = 'CREDIT_NOTE' AND financial_year = $2 FOR UPDATE`,
                [inv.registration_id, fy],
              )
            ).rows[0];
            if (sq === undefined)
              throw fieldError(
                'body',
                'no_sequence',
                `There is no credit note number sequence for financial year ${fy}. An administrator can add one in Settings → Numbering.`,
              );
            const ordinal = Number(sq.next_value);
            const problem = documentNumberProblem(sq.prefix, ordinal, sq.padding);
            if (problem !== null) throw fieldError('body', 'number_format', problem);
            const number = formatDocumentNumber(sq.prefix, ordinal, sq.padding);
            await c.query(
              'UPDATE billing.invoice_sequences SET next_value = next_value + 1 WHERE id = $1',
              [sq.id],
            );
            await c.query(
              `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, credit_note_id)
               VALUES ($1, $2, $3, $4, $5, 'ISSUED', $6)`,
              [sq.id, inv.registration_id, fy, ordinal, number, id],
            );

            // Snapshot: the credit as printed, with the original invoice's parties copied.
            const draft = await get(c, id);
            const original = (
              await c.query<{
                payload: Record<string, unknown>;
                total: string;
                issue_date: string | null;
              }>(
                `SELECT s.payload, s.total::text, i.issue_date::text FROM billing.invoice_snapshots s
                   JOIN billing.invoices i ON i.id = s.invoice_id WHERE s.invoice_id = $1`,
                [note.invoice_id],
              )
            ).rows[0];
            const payload = {
              schemaVersion: CREDIT_SNAPSHOT_SCHEMA_VERSION,
              kind: 'CREDIT_NOTE',
              calcVersion: CREDIT_CALC_VERSION,
              document: { number, issueDate, reason: draft.reason },
              original: {
                invoiceId: note.invoice_id,
                number: draft.invoice.number,
                issueDate: original?.issue_date ?? null,
                total: original?.total ?? null,
              },
              supplier: original?.payload.supplier ?? null,
              recipient: original?.payload.recipient ?? null,
              currency: draft.currency,
              lines: draft.lines.map((l) => ({
                position: l.position,
                description: l.description,
                sacHsn: originals.find((o) => o.invoiceItemId === l.invoiceItemId)?.sacHsn ?? null,
                quantity: l.quantity,
                taxable: l.taxable,
                taxes: l.taxes,
                total: l.total,
              })),
              totals: { taxable: draft.taxable, taxTotal: draft.taxTotal, total: draft.total },
            };
            const hash = createHash('sha256').update(canonicalJson(payload)).digest('hex');
            await c.query(
              `UPDATE billing.credit_notes SET state = 'ISSUED', issue_date = $2, issued_at = now(), issued_by = $3,
                      snapshot = $4, snapshot_hash = $5 WHERE id = $1`,
              [id, issueDate, actor.userId, JSON.stringify(payload), hash],
            );

            // Apply up to the invoice's outstanding balance; the rest stays unapplied.
            const bal = (
              await c.query<{ balance: string }>(
                'SELECT balance::text FROM billing.invoice_balances WHERE invoice_id = $1',
                [note.invoice_id],
              )
            ).rows[0];
            const outstanding = parseDecimal(bal?.balance ?? '0', { allowNegative: true });
            const total = parseDecimal(draft.total);
            const apply = cmp(outstanding, total) < 0 ? outstanding : total;
            if (apply.units > 0n)
              await c.query(
                `INSERT INTO billing.credit_applications (credit_note_id, invoice_id, kind, amount, effective_date, actor_id, request_id)
                 VALUES ($1, $2, 'APPLY', $3, $4, $5, $6)`,
                [
                  id,
                  note.invoice_id,
                  toFixed(apply, inv.minor_units),
                  issueDate,
                  actor.userId,
                  actor.requestId,
                ],
              );
            await audit(c, {
              actorId: actor.userId,
              action: 'credit.issued',
              entityType: 'credit_note',
              entityId: id,
              requestId: actor.requestId,
              summary: {
                number,
                invoiceId: note.invoice_id,
                total: draft.total,
                applied: toFixed(apply.units > 0n ? apply : parseDecimal('0'), inv.minor_units),
              },
            });
            return { status: 200, body: { id }, resourceId: id };
          },
        );
      });
    },
  };
}

export function registerCreditRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger; cursorSecret: string },
) {
  const service = createCreditService(deps.pool);
  const { logger, cursorSecret } = deps;
  const actorOf = (res: Response) => ({
    userId: principalOf(res).userId,
    requestId: requestIdOf(res),
    selfApprove: principalOf(res).permissions.has('document.approveown'),
  });
  const send = (res: Response, data: z.input<typeof CreditNote>, status = 200) => {
    sendContract(
      res,
      logger,
      dataEnvelope(CreditNote),
      { data, requestId: requestIdOf(res) },
      status,
    );
  };

  router.get('/credit-notes', requirePermission('invoice.read'), async (req, res) => {
    const q = parseRequest(CreditNoteQuery, 'query', req.query);
    const limit = q.limit === undefined ? PAGE_LIMIT_DEFAULT : Number(q.limit);
    if (limit < 1 || limit > PAGE_LIMIT_MAX)
      throw fieldError('query.limit', 'too_big', `Must be between 1 and ${String(PAGE_LIMIT_MAX)}`);
    const filters = { invoiceId: q.invoiceId ?? '' };
    let after: [string, string] | undefined;
    if (q.cursor !== undefined) {
      const [k, i] = decodeCursor(q.cursor, filters, cursorSecret).after;
      if (typeof k !== 'string' || typeof i !== 'string') throw new ApiError('VALIDATION_FAILED');
      after = [k, i];
    }
    const result = await service.list({
      ...(q.invoiceId === undefined ? {} : { invoiceId: q.invoiceId }),
      limit,
      ...(after === undefined ? {} : { after }),
    });
    sendContract(res, logger, listEnvelope(CreditNoteSummary), {
      data: result.rows,
      nextCursor:
        result.next === null ? null : encodeCursor({ after: result.next }, filters, cursorSecret),
      requestId: requestIdOf(res),
    });
  });
  router.get('/invoices/:id/creditable', requirePermission('invoice.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    sendContract(res, logger, dataEnvelope(Creditable), {
      data: await service.creditable(id),
      requestId: requestIdOf(res),
    });
  });
  router.post('/credit-notes', requirePermission('credit.manage'), async (req, res) => {
    const key = idempotencyKeyOf(req);
    const body = parseRequest(CreditNoteInput, 'body', req.body);
    const id = await service.create(body, key, actorOf(res));
    send(res, await service.get(id), 201);
  });
  router.get('/credit-notes/:id', requirePermission('invoice.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, await service.get(id));
  });
  router.patch('/credit-notes/:id', requirePermission('credit.manage'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(CreditNoteUpdate, 'body', req.body);
    await service.update(id, body, actorOf(res));
    send(res, await service.get(id));
  });
  router.post(
    '/credit-notes/:id/approve',
    requirePermission('invoice.approve'),
    async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const body = parseRequest(CreditNoteCommand, 'body', req.body);
      await service.approve(id, body, actorOf(res));
      send(res, await service.get(id));
    },
  );
  router.post('/credit-notes/:id/issue', requirePermission('invoice.issue'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const key = idempotencyKeyOf(req);
    const body = parseRequest(CreditNoteCommand, 'body', req.body);
    await service.issue(id, body, key, actorOf(res));
    send(res, await service.get(id));
  });
}
