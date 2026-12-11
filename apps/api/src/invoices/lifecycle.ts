import { createHash } from 'node:crypto';
import { convert, parseDecimal, toFixed } from '@billing/billing-engine';
import { enqueueJob } from '@billing/database';
import { documentNumberProblem, formatDocumentNumber } from '@billing/validation';
import type pg from 'pg';
import { ApiError } from '../http/api-error.js';
import { currentBranding } from '../branding/branding.js';
import { activeCustomTemplate } from '../settings/custom-templates.js';
import { assertRevision, audit, withTransaction } from '../lib/db.js';
import { canonicalJson, requestHash, runIdempotent } from '../lib/idempotency.js';
import { financialYearOf, localDate } from '../settings/repository.js';
import type { InvoiceRepository } from './repository.js';

/**
 * Invoice lifecycle commands, TX-01 (IMP-17; SRS-005 §08 SR-06.1–3; BSD-006 §18):
 * submit → approve (maker-checker, exact revision) → issue (number + snapshot + outbox in
 * one transaction) → cancel (only within the approved rule). Locks always follow the
 * order client → invoice → sequence. External calls (IRP, PDF) happen after commit, in
 * the worker (IMP-18/19).
 */

/**
 * PENDING FINANCE DECISION (D02): how long after issue an invoice may be cancelled
 * instead of corrected by a credit note. Conservative default: 24 hours.
 */
export const CANCELLATION_WINDOW_HOURS = 24;
export const SNAPSHOT_SCHEMA_VERSION = 1;

interface Actor {
  readonly userId: string;
  readonly requestId: string;
  /** Administrators (document.approveown): their own invoices need no second approver. */
  readonly selfApprove?: boolean;
}

const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });

export function createInvoiceLifecycle(pool: pg.Pool, repo: InvoiceRepository) {
  const { readStored, toDraft, loadContext, evaluate } = repo.internals;

  /** Locks the invoice row (after its client) and checks state and revision. */
  async function lockInvoice(
    c: pg.PoolClient,
    id: string,
    expectedRevision: number,
    states: readonly string[],
  ) {
    const peek = await c.query<{ client_id: string | null }>(
      'SELECT client_id FROM billing.invoices WHERE id = $1',
      [id],
    );
    if (peek.rows[0] === undefined) throw new ApiError('NOT_FOUND');
    const clientId = peek.rows[0].client_id;
    if (clientId !== null)
      await c.query('SELECT 1 FROM billing.clients WHERE id = $1 FOR UPDATE', [clientId]);
    const r = await c.query<{
      state: string;
      revision: number;
      created_by: string;
      issued_at: Date | null;
    }>(
      'SELECT state, revision, created_by, issued_at FROM billing.invoices WHERE id = $1 FOR UPDATE',
      [id],
    );
    const row = r.rows[0];
    if (row === undefined) throw new ApiError('NOT_FOUND');
    assertRevision(row.revision, expectedRevision);
    if (!states.includes(row.state))
      throw fieldError(
        'body',
        'wrong_state',
        `This action is not possible while the invoice is ${row.state.toLowerCase().replace('_', ' ')}`,
      );
    return row;
  }

  /** Stored content, evaluated with the current approved rules. */
  async function evaluateStored(c: pg.PoolClient, id: string) {
    const stored = await readStored(c, id);
    if (stored === null) throw new ApiError('NOT_FOUND');
    const draft = toDraft(stored.header, stored.lines);
    const ctx = await loadContext(c, draft);
    const ev = evaluate(draft, ctx);
    return { stored, draft, ctx, ev, contentHash: hashOf(draft) };
  }

  async function event(
    c: pg.PoolClient,
    id: string,
    from: string,
    to: string,
    revision: number,
    actor: Actor,
    reason: string | null = null,
  ) {
    const tz = await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings');
    await c.query(
      `INSERT INTO billing.invoice_events (invoice_id, from_state, to_state, revision, actor_id, effective_date, reason, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        from,
        to,
        revision,
        actor.userId,
        localDate(new Date(), tz.rows[0]?.timezone ?? 'Asia/Kolkata'),
        reason,
        actor.requestId,
      ],
    );
  }

  async function approval(
    c: pg.PoolClient,
    id: string,
    revision: number,
    action: string,
    hash: string,
    actor: Actor,
    reason: string | null = null,
  ) {
    await c.query(
      `INSERT INTO billing.invoice_approvals (invoice_id, revision, actor_id, action, reason, content_hash, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, revision, actor.userId, action, reason, hash, actor.requestId],
    );
  }

  const issuesError = (issues: readonly { path: string; code: string; message: string }[]) =>
    new ApiError('VALIDATION_FAILED', {
      fields: issues.map((i) => ({ path: `body.${i.path}`, code: i.code, message: i.message })),
    });

  return {
    /** DRAFT → PENDING_APPROVAL: a complete, valid draft; the revision is captured. */
    async submit(id: string, expectedRevision: number, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const row = await lockInvoice(c, id, expectedRevision, ['DRAFT']);
        const { ev, contentHash } = await evaluateStored(c, id);
        if (ev.issues.length > 0) throw issuesError(ev.issues);
        await c.query(`UPDATE billing.invoices SET state = 'PENDING_APPROVAL' WHERE id = $1`, [id]);
        await approval(c, id, row.revision, 'SUBMIT', contentHash, actor);
        await event(c, id, 'DRAFT', 'PENDING_APPROVAL', row.revision, actor);
        await audit(c, {
          actorId: actor.userId,
          action: 'invoice.submitted',
          entityType: 'invoice',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: row.revision },
        });
        // An administrator's own invoice is approved on submit (owner decision 2026-12-07).
        if (actor.selfApprove === true) {
          await c.query(`UPDATE billing.invoices SET state = 'APPROVED' WHERE id = $1`, [id]);
          await approval(c, id, row.revision, 'APPROVE', contentHash, actor);
          await event(c, id, 'PENDING_APPROVAL', 'APPROVED', row.revision, actor);
          await audit(c, {
            actorId: actor.userId,
            action: 'invoice.approved',
            entityType: 'invoice',
            entityId: id,
            requestId: actor.requestId,
            summary: { revision: row.revision, selfApproved: true },
          });
        }
      });
    },

    /** PENDING_APPROVAL → DRAFT with a reason. */
    async returnToDraft(id: string, expectedRevision: number, reason: string, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const row = await lockInvoice(c, id, expectedRevision, ['PENDING_APPROVAL']);
        const { contentHash } = await evaluateStored(c, id);
        await c.query(`UPDATE billing.invoices SET state = 'DRAFT' WHERE id = $1`, [id]);
        await approval(c, id, row.revision, 'RETURN', contentHash, actor, reason);
        await event(c, id, 'PENDING_APPROVAL', 'DRAFT', row.revision, actor, reason);
        await audit(c, {
          actorId: actor.userId,
          action: 'invoice.returned',
          entityType: 'invoice',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: row.revision },
        });
      });
    },

    /**
     * PENDING_APPROVAL → APPROVED for the exact submitted revision. Maker-checker (D03 #4):
     * whoever created or submitted the invoice may not approve it.
     */
    async approve(id: string, expectedRevision: number, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const row = await lockInvoice(c, id, expectedRevision, ['PENDING_APPROVAL']);
        const submit = await c.query<{ actor_id: string; content_hash: string }>(
          `SELECT actor_id, content_hash FROM billing.invoice_approvals
            WHERE invoice_id = $1 AND revision = $2 AND action = 'SUBMIT' ORDER BY created_at DESC LIMIT 1`,
          [id, row.revision],
        );
        const s = submit.rows[0];
        if (s === undefined)
          throw fieldError('body', 'not_submitted', 'This revision was not submitted');
        if (
          actor.selfApprove !== true &&
          (actor.userId === row.created_by || actor.userId === s.actor_id)
        )
          throw new ApiError('FORBIDDEN', {
            message: 'You prepared this invoice, so an administrator must approve it.',
          });
        const { contentHash } = await evaluateStored(c, id);
        if (contentHash !== s.content_hash)
          throw fieldError(
            'body',
            'content_changed',
            'The invoice changed after it was submitted; it must be resubmitted',
          );
        await c.query(`UPDATE billing.invoices SET state = 'APPROVED' WHERE id = $1`, [id]);
        await approval(c, id, row.revision, 'APPROVE', contentHash, actor);
        await event(c, id, 'PENDING_APPROVAL', 'APPROVED', row.revision, actor);
        await audit(c, {
          actorId: actor.userId,
          action: 'invoice.approved',
          entityType: 'invoice',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: row.revision },
        });
      });
    },

    /** APPROVED → DRAFT: the approval is revoked; a new revision must be approved again. */
    async reopen(id: string, expectedRevision: number, reason: string, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const row = await lockInvoice(c, id, expectedRevision, ['APPROVED']);
        const { contentHash } = await evaluateStored(c, id);
        await approval(c, id, row.revision, 'REVOKE', contentHash, actor, reason);
        await c.query(
          `UPDATE billing.invoices SET state = 'DRAFT', revision = revision + 1 WHERE id = $1`,
          [id],
        );
        await event(c, id, 'APPROVED', 'DRAFT', row.revision + 1, actor, reason);
        await audit(c, {
          actorId: actor.userId,
          action: 'invoice.reopened',
          entityType: 'invoice',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: row.revision },
        });
      });
    },

    /**
     * APPROVED → ISSUED (or STATUTORY_PENDING when e-invoicing applies), TX-01: revalidate
     * the approved revision and current rules, reserve the next number, freeze the
     * snapshot and enqueue the PDF or IRP job, atomically and idempotently. A concurrent
     * or repeated request never produces a second number.
     */
    async issue(
      id: string,
      expectedRevision: number,
      key: string,
      actor: Actor,
    ): Promise<{ replayed: boolean }> {
      return withTransaction(pool, async (c) => {
        const result = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'invoice.issue',
            key,
            hash: requestHash({
              route: 'POST /invoices/:id/issue',
              resourceId: id,
              revision: expectedRevision,
              body: {},
            }),
          },
          async () => {
            const peek = await c.query<{ state: string }>(
              'SELECT state FROM billing.invoices WHERE id = $1',
              [id],
            );
            if (peek.rows[0]?.state === 'ISSUED' || peek.rows[0]?.state === 'STATUTORY_PENDING') {
              // Someone else issued it first: one record, no new number.
              return { status: 200, body: { id }, resourceId: id };
            }
            const row = await lockInvoice(c, id, expectedRevision, [
              'APPROVED',
              'ISSUED',
              'STATUTORY_PENDING',
            ]);
            if (row.state !== 'APPROVED') return { status: 200, body: { id }, resourceId: id };
            const approved = await c.query<{ content_hash: string }>(
              `SELECT content_hash FROM billing.invoice_approvals WHERE invoice_id = $1 AND revision = $2 AND action = 'APPROVE'`,
              [id, row.revision],
            );
            const { stored, draft, ctx, ev, contentHash } = await evaluateStored(c, id);
            if (approved.rows[0]?.content_hash !== contentHash)
              throw fieldError(
                'body',
                'stale_approval',
                'The approval does not match this content; reopen and approve again',
              );
            // Rules, registration, LUT and rates must still be valid on the invoice date.
            if (
              ev.issues.length > 0 ||
              ev.calc === null ||
              ctx.currency === null ||
              draft.issueDate === undefined ||
              draft.registrationId === undefined
            )
              throw issuesError(
                ev.issues.length > 0
                  ? ev.issues
                  : [{ path: 'body', code: 'incomplete', message: 'The invoice is incomplete' }],
              );

            // Number: lock the sequence of this registration, document type and year.
            const fy = financialYearOf(draft.issueDate);
            const seq = await c.query<{
              id: string;
              prefix: string;
              padding: number;
              next_value: string;
            }>(
              `SELECT id, prefix, padding, next_value::text FROM billing.invoice_sequences
                WHERE registration_id = $1 AND document_type = 'INVOICE' AND financial_year = $2 FOR UPDATE`,
              [draft.registrationId, fy],
            );
            const sq = seq.rows[0];
            if (sq === undefined)
              throw fieldError(
                'body.issueDate',
                'no_sequence',
                `There is no invoice number sequence for financial year ${fy}`,
              );
            const ordinal = Number(sq.next_value);
            const problem = documentNumberProblem(sq.prefix, ordinal, sq.padding);
            if (problem !== null) throw fieldError('body', 'number_format', problem);
            const number = formatDocumentNumber(sq.prefix, ordinal, sq.padding);
            await c.query(
              'UPDATE billing.invoice_sequences SET next_value = next_value + 1 WHERE id = $1',
              [sq.id],
            );
            const einvoicing =
              (
                await c.query<{ einvoicing_required: boolean }>(
                  'SELECT einvoicing_required FROM billing.tax_registrations WHERE id = $1',
                  [draft.registrationId],
                )
              ).rows[0]?.einvoicing_required === true;
            const num = await c.query<{ id: string }>(
              `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, invoice_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
              [
                sq.id,
                draft.registrationId,
                fy,
                ordinal,
                number,
                einvoicing ? 'RESERVED' : 'ISSUED',
                id,
              ],
            );
            const numberId = num.rows[0]?.id ?? '';

            // Snapshot: one calculation, frozen with everything printed on the document.
            const payload = await buildPayload(c, {
              id,
              number,
              stored,
              draft,
              ctx,
              ev,
              revision: row.revision,
            });
            const payloadHash = createHash('sha256').update(canonicalJson(payload)).digest('hex');
            const calc = ev.calc;
            const base = ctx.baseCurrency;
            const foreign = ctx.currency.code !== base;
            const reportingRate =
              foreign && draft.reportingRateId !== undefined
                ? ctx.rates.get(draft.reportingRateId)
                : undefined;
            const statutoryRate =
              draft.statutoryRateId === undefined
                ? undefined
                : ctx.rates.get(draft.statutoryRateId);
            const baseMinor =
              (
                await c.query<{ minor_units: number }>(
                  'SELECT minor_units FROM billing.currencies WHERE code = $1',
                  [base],
                )
              ).rows[0]?.minor_units ?? 2;
            await c.query(
              `INSERT INTO billing.invoice_snapshots (invoice_id, frozen_revision, payload, payload_hash, calc_version, rounding_policy,
                      gross, line_discount, document_discount, taxable, tax_total, rounding, total, currency,
                      reporting_currency, reporting_rate_id, reporting_rate, reporting_total, statutory_rate_id, statutory_rate,
                      export_authorization_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
              [
                id,
                row.revision,
                JSON.stringify(payload),
                payloadHash,
                calc.calculationVersion,
                calc.roundingPolicy,
                calc.totals.gross,
                calc.totals.lineDiscount,
                calc.totals.documentDiscount,
                calc.totals.taxable,
                calc.totals.taxTotal,
                calc.totals.rounding,
                calc.totals.total,
                ctx.currency.code,
                base,
                reportingRate?.id ?? null,
                reportingRate?.rate ?? '1',
                reportingRate === undefined
                  ? calc.totals.total
                  : convert(calc.totals.total, reportingRate.rate, baseMinor),
                statutoryRate?.id ?? null,
                statutoryRate?.rate ?? null,
                draft.exportAuthorizationId ?? null,
              ],
            );

            const to = einvoicing ? 'STATUTORY_PENDING' : 'ISSUED';
            await c.query(
              `UPDATE billing.invoices SET state = $2::varchar, issued_at = CASE WHEN $2::varchar = 'ISSUED' THEN now() ELSE NULL END WHERE id = $1`,
              [id, to],
            );
            if (einvoicing) {
              await c.query(
                `INSERT INTO billing.invoice_registrations (invoice_id, document_number_id, provider, request_hash) VALUES ($1, $2, 'irp', $3)`,
                [id, numberId, payloadHash],
              );
              await enqueueJob(c, {
                key: `irp.register:${id}`,
                type: 'irp.register',
                payload: { invoiceId: id },
                requestId: actor.requestId,
                maxAttempts: 8,
              });
            } else {
              await queuePdf(c, id, 1, actor.requestId);
            }
            await event(c, id, 'APPROVED', to, row.revision, actor);
            await audit(c, {
              actorId: actor.userId,
              action: 'invoice.issued',
              entityType: 'invoice',
              entityId: id,
              requestId: actor.requestId,
              summary: { number, state: to, total: calc.totals.total, currency: ctx.currency.code },
            });
            return { status: 200, body: { id, number }, resourceId: id };
          },
        );
        return { replayed: result.replayed };
      });
    },

    /**
     * DRAFT / PENDING_APPROVAL / APPROVED → DISCARDED (administrators). Never numbered, so
     * the invoice series keeps no gap; the record and its history are kept, not deleted.
     */
    async discard(id: string, expectedRevision: number, reason: string, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const row = await lockInvoice(c, id, expectedRevision, [
          'DRAFT',
          'PENDING_APPROVAL',
          'APPROVED',
        ]);
        await c.query(`UPDATE billing.invoices SET state = 'DISCARDED' WHERE id = $1`, [id]);
        await event(c, id, row.state, 'DISCARDED', row.revision, actor, reason);
        await audit(c, {
          actorId: actor.userId,
          action: 'invoice.discarded',
          entityType: 'invoice',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: row.revision, from: row.state },
        });
      });
    },

    /**
     * ISSUED → CANCELLED, only within the approved window (D02, pending) and never for an
     * e-invoice (statutory cancellation is a separate provider flow, IMP-18). The number
     * becomes VOID and is never reused.
     */
    async cancel(
      id: string,
      expectedRevision: number,
      reason: string,
      key: string,
      actor: Actor,
      now: Date = new Date(),
    ) {
      await withTransaction(pool, async (c) => {
        await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'invoice.cancel',
            key,
            hash: requestHash({
              route: 'POST /invoices/:id/cancel',
              resourceId: id,
              revision: expectedRevision,
              body: { reason },
            }),
          },
          async () => {
            const row = await lockInvoice(c, id, expectedRevision, ['ISSUED']);
            const irp = await c.query(
              'SELECT 1 FROM billing.invoice_registrations WHERE invoice_id = $1',
              [id],
            );
            if ((irp.rowCount ?? 0) > 0)
              throw fieldError(
                'body',
                'statutory_cancellation',
                'E-invoices are cancelled through the IRP; use the statutory cancellation',
              );
            // Money or credit already applied: cancelling would strand it on a void
            // invoice. Deallocate/reverse first (credits cannot be undone: D02).
            const settled = (
              await c.query<{ paid: string; credited: string; credits: string }>(
                `SELECT b.paid::text, b.credited::text,
                        (SELECT count(*) FROM billing.credit_notes cn
                          WHERE cn.invoice_id = $1 AND cn.state IN ('ISSUED', 'STATUTORY_PENDING'))::text AS credits
                   FROM billing.invoice_balances b WHERE b.invoice_id = $1`,
                [id],
              )
            ).rows[0];
            if (settled !== undefined && settled.credits !== '0')
              throw fieldError(
                'body',
                'has_credit_note',
                'This invoice has a credit note, so it can no longer be cancelled',
              );
            if (settled !== undefined && Number(settled.paid) !== 0)
              throw fieldError(
                'body',
                'has_payments',
                'Payments are applied to this invoice. Reverse or deallocate them before cancelling.',
              );
            const issuedAt = row.issued_at ?? now;
            if (now.getTime() - issuedAt.getTime() > CANCELLATION_WINDOW_HOURS * 3_600_000)
              throw fieldError(
                'body',
                'cancellation_window',
                `Invoices can only be cancelled within ${String(CANCELLATION_WINDOW_HOURS)} hours of issue; issue a credit note instead`,
              );
            const tz =
              (await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings'))
                .rows[0]?.timezone ?? 'Asia/Kolkata';
            await c.query(
              `UPDATE billing.invoices SET state = 'CANCELLED', cancelled_at = now(), cancellation_date = $2 WHERE id = $1`,
              [id, localDate(now, tz)],
            );
            await c.query(
              `UPDATE billing.document_numbers SET state = 'VOID' WHERE invoice_id = $1`,
              [id],
            );
            await event(c, id, 'ISSUED', 'CANCELLED', row.revision, actor, reason);
            await audit(c, {
              actorId: actor.userId,
              action: 'invoice.cancelled',
              entityType: 'invoice',
              entityId: id,
              requestId: actor.requestId,
              summary: { revision: row.revision },
            });
            return { status: 200, body: { id }, resourceId: id };
          },
        );
      });
    },
  };
}

/** A new PDF generation for an issued invoice, rendered by the worker from the snapshot. */
export async function queuePdf(
  c: pg.PoolClient,
  invoiceId: string,
  generation: number,
  requestId: string,
): Promise<void> {
  await c.query(
    `INSERT INTO billing.documents (kind, invoice_id, generation, status) VALUES ('INVOICE_PDF', $1, $2, 'QUEUED')`,
    [invoiceId, generation],
  );
  await enqueueJob(c, {
    key: `invoice.pdf:${invoiceId}:${String(generation)}`,
    type: 'invoice.pdf',
    payload: { invoiceId, generation },
    requestId,
    maxAttempts: 5,
  });
}

/** Canonical content hash of a draft (what an approval binds). */
export function hashOf(draft: unknown): string {
  return createHash('sha256').update(canonicalJson(draft)).digest('hex');
}

type Internals = InvoiceRepository['internals'];
type Evaluation = ReturnType<Internals['evaluate']>;
type Stored = NonNullable<Awaited<ReturnType<Internals['readStored']>>>;
type DraftT = ReturnType<Internals['toDraft']>;
type Ctx = Awaited<ReturnType<Internals['loadContext']>>;

/** The frozen, printable payload (schemaVersion 1). Master data is copied, never joined later. */
async function buildPayload(
  c: pg.PoolClient,
  x: {
    id: string;
    number: string;
    stored: Stored;
    draft: DraftT;
    ctx: Ctx;
    ev: Evaluation;
    revision: number;
  },
) {
  const { draft, ctx, ev } = x;
  const calc = ev.calc;
  if (calc === null || ctx.currency === null) throw new ApiError('INTERNAL_ERROR');
  const company = (
    await c.query<{
      legal_name: string;
      display_name: string | null;
      address: unknown;
      email: string | null;
      phone: string | null;
      website: string | null;
      version: number;
    }>(
      `SELECT legal_name, display_name, address, email, phone, website, version FROM billing.company_versions WHERE id = $1`,
      [ctx.companyVersionId],
    )
  ).rows[0];
  const reg = (
    await c.query<{
      label: string;
      tax_id: string | null;
      state_code: string | null;
      jurisdiction: string;
    }>(
      'SELECT label, tax_id, state_code, jurisdiction FROM billing.tax_registrations WHERE id = $1',
      [draft.registrationId],
    )
  ).rows[0];
  const client = (
    await c.query<{
      name: string;
      legal_name: string | null;
      country: string;
      tax_status: string;
      tax_id: string | null;
    }>('SELECT name, legal_name, country, tax_status, tax_id FROM billing.clients WHERE id = $1', [
      draft.clientId,
    ])
  ).rows[0];
  const address = (
    await c.query<{
      line1: string;
      line2: string | null;
      city: string;
      state_code: string | null;
      postcode: string | null;
      country: string;
    }>(
      `SELECT line1, line2, city, state_code, postcode, country FROM billing.client_addresses
        WHERE client_id = $1 AND kind = 'BILLING' AND is_default AND archived_at IS NULL`,
      [draft.clientId],
    )
  ).rows[0];
  const contact = (
    await c.query<{ name: string; email: string | null; phone: string | null }>(
      `SELECT name, email, phone FROM billing.client_contacts WHERE client_id = $1 AND is_primary AND archived_at IS NULL`,
      [draft.clientId],
    )
  ).rows[0];
  const bank =
    draft.bankAccountId === undefined
      ? undefined
      : (
          await c.query<{
            label: string;
            holder: string;
            bank_name: string;
            masked_account: string;
            account_ciphertext: string;
            ifsc: string | null;
            swift: string | null;
            currency: string;
          }>(
            'SELECT label, holder, bank_name, masked_account, account_ciphertext, ifsc, swift, currency FROM billing.bank_accounts WHERE id = $1',
            [draft.bankAccountId],
          )
        ).rows[0];
  const money = (s: string) => toFixed(parseDecimal(s), ctx.currency?.minorUnits ?? 2);
  // The branding in force at issue: later design changes never alter this invoice's PDF.
  const branding = await currentBranding(c);
  // Likewise the uploaded template in use (none: the built-in template).
  const custom = await activeCustomTemplate(c);
  if (custom !== undefined && custom.line_slots !== null && draft.lines.length > custom.line_slots)
    throw new ApiError('VALIDATION_FAILED', {
      message: `The invoice template "${custom.name}" has room for ${String(custom.line_slots)} lines; this invoice has ${String(draft.lines.length)}. Use fewer lines or switch to another template in Settings.`,
      fields: [],
    });
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    invoiceId: x.id,
    frozenRevision: x.revision,
    document: {
      number: x.number,
      type: ev.documentType,
      supplyType: ev.supplyType,
      mode: draft.mode ?? null,
      issueDate: draft.issueDate ?? null,
      dueDate: draft.dueDate ?? null,
      placeOfSupply: draft.placeOfSupply ?? null,
      reverseCharge: draft.reverseCharge ?? false,
      currency: ctx.currency.code,
      reference: draft.reference ?? null,
      notes: draft.notes ?? null,
      declaration: draft.declaration ?? null,
    },
    supplier: {
      companyVersionId: ctx.companyVersionId,
      companyVersion: company?.version ?? null,
      legalName: company?.legal_name ?? null,
      displayName: company?.display_name ?? null,
      address: company?.address ?? null,
      email: company?.email ?? null,
      phone: company?.phone ?? null,
      website: company?.website ?? null,
      registrationId: draft.registrationId ?? null,
      registrationLabel: reg?.label ?? null,
      gstin: reg?.tax_id ?? null,
      stateCode: reg?.state_code ?? null,
    },
    recipient: {
      clientId: draft.clientId ?? null,
      name: client?.name ?? null,
      legalName: client?.legal_name ?? null,
      country: client?.country ?? null,
      taxStatus: client?.tax_status ?? null,
      taxId: client?.tax_id ?? null,
      billingAddress: address ?? null,
      contact: contact ?? null,
    },
    lines: draft.lines.map((l, i) => {
      const r = calc.lines[i];
      const profile = l.taxProfileId === undefined ? undefined : ctx.profiles.get(l.taxProfileId);
      return {
        position: i + 1,
        description: l.description ?? '',
        sacHsn: l.sacHsn ?? null,
        unit: l.unit ?? null,
        quantity: l.quantity ?? null,
        unitPrice: l.unitPrice ?? null,
        discount: l.discount ?? null,
        taxRule:
          profile === undefined
            ? null
            : { key: profile.profileKey, version: profile.version, treatment: profile.treatment },
        gross: r?.gross ?? null,
        lineDiscount: r?.lineDiscount ?? null,
        allocatedDiscount: r?.allocatedDiscount ?? null,
        taxable: r?.taxable ?? null,
        taxTotal: r?.taxTotal ?? null,
        lineTotal: r?.lineTotal ?? null,
        taxes: (r?.components ?? []).map((t) => ({
          code: t.code,
          rate: t.rate,
          taxableBase: t.taxableBase,
          amount: t.amount,
        })),
      };
    }),
    documentDiscount: draft.documentDiscount ?? null,
    totals: { ...calc.totals },
    taxBreakdown: calc.taxBreakdown.map((t) => ({ ...t, amount: money(t.amount) })),
    calculation: { version: calc.calculationVersion, roundingPolicy: calc.roundingPolicy },
    brandingVersionId: branding?.id ?? null,
    customTemplateId: custom?.id ?? null,
    fx: {
      reportingRateId: draft.reportingRateId ?? null,
      statutoryRateId: draft.statutoryRateId ?? null,
    },
    // Payment instructions: the account number stays encrypted; only the PDF renderer
    // (with the field key) prints it in full.
    bank:
      bank === undefined
        ? null
        : {
            label: bank.label,
            holder: bank.holder,
            bankName: bank.bank_name,
            maskedAccount: bank.masked_account,
            accountCiphertext: bank.account_ciphertext,
            ifsc: bank.ifsc,
            swift: bank.swift,
            currency: bank.currency,
          },
  };
}

export type InvoiceLifecycle = ReturnType<typeof createInvoiceLifecycle>;
