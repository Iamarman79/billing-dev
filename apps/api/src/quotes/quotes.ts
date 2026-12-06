import { createHash } from 'node:crypto';
import { parseDecimal, toFixed } from '@billing/billing-engine';
import type { Logger } from '@billing/shared';
import {
  InvoiceDraftInput,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  Quote,
  QuoteAcceptInput,
  QuoteCommand,
  QuoteDeclineInput,
  QuoteInput,
  QuoteQuery,
  QuoteSummary,
  QuoteUpdate,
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
import type { InvoiceRepository } from '../invoices/repository.js';
import { type Db, assertRevision, audit, iso, withTransaction } from '../lib/db.js';
import { canonicalJson, idempotencyKeyOf, requestHash, runIdempotent } from '../lib/idempotency.js';
import { financialYearOf, localDate } from '../settings/repository.js';

/**
 * Quotations, TX-04 (IMP-28; SRS-005 SR-11.1–2; BSD-006 §13, §18; AT-17):
 * - a version is frozen when shared (with its number and assumed totals); changing a
 *   shared, accepted or declined quote starts a new revision and voids any acceptance;
 * - acceptance records the exact revision, date and evidence reference;
 * - conversion (lock client → quotation) creates ONE linked draft invoice through the
 *   normal draft code; a retry returns the same draft; expired quotes are refused; tax is
 *   recalculated when the invoice is issued.
 */
const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });
const requestIdOf = (res: Response) => String(res.locals.requestId);
const IdParams = z.strictObject({ id: z.uuid() });
interface Actor {
  userId: string;
  requestId: string;
}
type Fields = z.output<typeof QuoteInput>;
type Draft = z.output<typeof InvoiceDraftInput>;
type State = z.output<typeof Quote>['state'];

export function createQuoteService(pool: pg.Pool, invoices: InvoiceRepository) {
  async function today(c: Db): Promise<string> {
    const tz =
      (await c.query<{ timezone: string }>('SELECT timezone FROM billing.company_settings')).rows[0]
        ?.timezone ?? 'Asia/Kolkata';
    return localDate(new Date(), tz);
  }

  /** The quote as an invoice draft (dates map to issue/due for the preview only). */
  const draftOf = (
    f: Omit<Fields, 'quoteDate' | 'validUntil'>,
    dates?: { issue: string; due: string },
  ): Draft =>
    InvoiceDraftInput.parse({
      clientId: f.clientId,
      registrationId: f.registrationId,
      currency: f.currency,
      ...(dates === undefined ? {} : { issueDate: dates.issue, dueDate: dates.due }),
      ...(f.mode === undefined ? {} : { mode: f.mode }),
      ...(f.placeOfSupply === undefined ? {} : { placeOfSupply: f.placeOfSupply }),
      ...(f.notes === undefined ? {} : { notes: f.notes }),
      lines: f.lines.map((l) => ({ ...l, id: undefined })),
    });

  async function writeVersion(c: pg.PoolClient, versionId: string, f: Fields) {
    await c.query('DELETE FROM billing.quotation_items WHERE quotation_version_id = $1', [
      versionId,
    ]);
    for (const [i, l] of f.lines.entries()) {
      if (l.quantity === undefined || l.unitPrice === undefined)
        throw fieldError(
          `body.lines.${String(i)}.quantity`,
          'required',
          'Enter the quantity and price',
        );
      await c.query(
        `INSERT INTO billing.quotation_items (quotation_version_id, position, service_id, description, sac_hsn, unit,
                quantity, unit_price, discount_kind, discount_input, tax_profile_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          versionId,
          i + 1,
          l.serviceId ?? null,
          l.description ?? null,
          l.sacHsn ?? null,
          l.unit ?? null,
          l.quantity,
          l.unitPrice,
          l.discount?.kind ?? null,
          l.discount?.value ?? null,
          l.taxProfileId ?? null,
        ],
      );
    }
    // Assumed totals from the same calculation as invoices (nothing is written there).
    const preview = await invoices.preview(draftOf(f, { issue: f.quoteDate, due: f.validUntil }));
    await c.query(
      `UPDATE billing.quotation_versions SET registration_id = $2, quote_date = $3, valid_until = $4, currency = $5,
              mode = $6, place_of_supply = $7, notes = $8, totals = $9 WHERE id = $1`,
      [
        versionId,
        f.registrationId,
        f.quoteDate,
        f.validUntil,
        f.currency,
        f.mode ?? null,
        f.placeOfSupply ?? null,
        f.notes ?? null,
        preview.totals === null ? null : JSON.stringify(preview.totals),
      ],
    );
  }

  async function lockQuote(c: pg.PoolClient, id: string) {
    const peek = (
      await c.query<{ client_id: string }>(
        'SELECT client_id FROM billing.quotations WHERE id = $1',
        [id],
      )
    ).rows[0];
    if (peek === undefined) throw new ApiError('NOT_FOUND');
    await c.query('SELECT 1 FROM billing.clients WHERE id = $1 FOR UPDATE', [peek.client_id]);
    const q = (
      await c.query<{
        state: State;
        revision: number;
        client_id: string;
        converted_invoice_id: string | null;
        version_id: string;
        registration_id: string;
        quote_date: string;
        valid_until: string;
        shared_at: Date | null;
      }>(
        `SELECT q.state, q.revision, q.client_id, q.converted_invoice_id, v.id AS version_id, v.registration_id,
                v.quote_date::text, v.valid_until::text, v.shared_at
           FROM billing.quotations q
           JOIN billing.quotation_versions v ON v.quotation_id = q.id AND v.revision = q.revision
          WHERE q.id = $1 FOR UPDATE OF q`,
        [id],
      )
    ).rows[0];
    if (q === undefined) throw new ApiError('NOT_FOUND');
    return q;
  }

  async function versionFields(c: Db, versionId: string, clientId: string): Promise<Fields> {
    const v = (
      await c.query<{
        registration_id: string;
        quote_date: string;
        valid_until: string;
        currency: string;
        mode: Fields['mode'] | null;
        place_of_supply: string | null;
        notes: string | null;
      }>(
        `SELECT registration_id, quote_date::text, valid_until::text, currency, mode, place_of_supply, notes
           FROM billing.quotation_versions WHERE id = $1`,
        [versionId],
      )
    ).rows[0];
    if (v === undefined) throw new ApiError('NOT_FOUND');
    const items = await itemsOf(c, versionId);
    return QuoteInput.parse({
      clientId,
      registrationId: v.registration_id,
      quoteDate: v.quote_date,
      validUntil: v.valid_until,
      currency: v.currency,
      ...(v.mode === null ? {} : { mode: v.mode }),
      ...(v.place_of_supply === null ? {} : { placeOfSupply: v.place_of_supply }),
      ...(v.notes === null ? {} : { notes: v.notes }),
      lines: items.map((l) => ({
        ...(l.serviceId === null ? {} : { serviceId: l.serviceId }),
        ...(l.description === null ? {} : { description: l.description }),
        ...(l.sacHsn === null ? {} : { sacHsn: l.sacHsn }),
        ...(l.unit === null ? {} : { unit: l.unit }),
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        ...(l.discount === null ? {} : { discount: l.discount }),
        ...(l.taxProfileId === null ? {} : { taxProfileId: l.taxProfileId }),
      })),
    });
  }

  async function itemsOf(c: Db, versionId: string) {
    const trim = (v: string) => toFixed(parseDecimal(v), 6).replace(/\.?0+$/, '');
    return (
      await c.query<{
        position: number;
        service_id: string | null;
        description: string | null;
        sac_hsn: string | null;
        unit: string | null;
        quantity: string;
        unit_price: string;
        discount_kind: 'PERCENT' | 'AMOUNT' | null;
        discount_input: string | null;
        tax_profile_id: string | null;
      }>(
        `SELECT position, service_id, description, sac_hsn, unit, quantity::text, unit_price::text, discount_kind,
                discount_input::text, tax_profile_id
           FROM billing.quotation_items WHERE quotation_version_id = $1 ORDER BY position`,
        [versionId],
      )
    ).rows.map((r) => ({
      position: r.position,
      serviceId: r.service_id,
      description: r.description,
      sacHsn: r.sac_hsn,
      unit: r.unit,
      quantity: trim(r.quantity),
      unitPrice: trim(r.unit_price),
      discount:
        r.discount_kind === null || r.discount_input === null
          ? null
          : { kind: r.discount_kind, value: trim(r.discount_input) },
      taxProfileId: r.tax_profile_id,
    }));
  }

  /** Shared/accepted quotes past their validity are reported as expired. */
  const effective = (state: State, validUntil: string, day: string): State =>
    (state === 'SHARED' || state === 'ACCEPTED') && validUntil < day ? 'EXPIRED' : state;

  async function get(c: Db, id: string): Promise<z.input<typeof Quote>> {
    const q = (
      await c.query<{
        id: string;
        number: string | null;
        client_id: string;
        client_name: string;
        state: State;
        revision: number;
        version_id: string;
        registration_id: string;
        quote_date: string;
        valid_until: string;
        currency: string;
        mode: string | null;
        place_of_supply: string | null;
        notes: string | null;
        totals: z.input<typeof Quote>['totals'];
        shared_at: Date | null;
        accepted_revision: number | null;
        accepted_on: string | null;
        acceptance_reference: string | null;
        accepted_by: string | null;
        declined_reason: string | null;
        converted_invoice_id: string | null;
        created_by: string;
        updated_at: Date;
      }>(
        `SELECT q.id, dn.number, q.client_id, cl.name AS client_name, q.state, q.revision, v.id AS version_id,
                v.registration_id, v.quote_date::text, v.valid_until::text, v.currency, v.mode, v.place_of_supply, v.notes,
                v.totals, v.shared_at, q.accepted_revision, q.accepted_on::text, q.acceptance_reference,
                au.display_name AS accepted_by, q.declined_reason, q.converted_invoice_id,
                cu.display_name AS created_by, q.updated_at
           FROM billing.quotations q
           JOIN billing.quotation_versions v ON v.quotation_id = q.id AND v.revision = q.revision
           JOIN billing.clients cl ON cl.id = q.client_id
           JOIN billing.users cu ON cu.id = q.created_by
           LEFT JOIN billing.users au ON au.id = q.accepted_by
           LEFT JOIN billing.document_numbers dn ON dn.quotation_id = q.id
          WHERE q.id = $1`,
        [id],
      )
    ).rows[0];
    if (q === undefined) throw new ApiError('NOT_FOUND');
    const versions = await c.query<{
      revision: number;
      quote_date: string;
      valid_until: string;
      shared_at: Date | null;
      total: string | null;
    }>(
      `SELECT revision, quote_date::text, valid_until::text, shared_at, totals->>'total' AS total
         FROM billing.quotation_versions WHERE quotation_id = $1 ORDER BY revision DESC`,
      [id],
    );
    return {
      id: q.id,
      number: q.number,
      client: { id: q.client_id, name: q.client_name },
      state: effective(q.state, q.valid_until, await today(c)),
      revision: q.revision,
      registrationId: q.registration_id,
      quoteDate: q.quote_date,
      validUntil: q.valid_until,
      currency: q.currency,
      mode: q.mode,
      placeOfSupply: q.place_of_supply,
      notes: q.notes,
      lines: await itemsOf(c, q.version_id),
      totals: q.totals,
      sharedAt: iso(q.shared_at),
      acceptance:
        q.accepted_revision === null || q.accepted_on === null
          ? null
          : {
              revision: q.accepted_revision,
              acceptedOn: q.accepted_on,
              reference: q.acceptance_reference ?? '',
              recordedBy: q.accepted_by ?? '',
            },
      declinedReason: q.declined_reason,
      invoiceId: q.converted_invoice_id,
      versions: versions.rows.map((v) => ({
        revision: v.revision,
        quoteDate: v.quote_date,
        validUntil: v.valid_until,
        sharedAt: iso(v.shared_at),
        total: v.total,
      })),
      createdBy: q.created_by,
      updatedAt: iso(q.updated_at) ?? '',
    };
  }

  return {
    get: (id: string) => get(pool, id),

    async list(q: { clientId?: string; limit: number; after?: [string, string] }) {
      const day = await today(pool);
      const rows = await pool.query<{
        id: string;
        number: string | null;
        client_name: string;
        state: State;
        revision: number;
        quote_date: string;
        valid_until: string;
        currency: string;
        total: string | null;
        converted_invoice_id: string | null;
        updated_at: Date;
        k: string;
      }>(
        `SELECT q.id, dn.number, cl.name AS client_name, q.state, q.revision, v.quote_date::text, v.valid_until::text,
                v.currency, v.totals->>'total' AS total, q.converted_invoice_id, q.updated_at,
                to_char(q.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS k
           FROM billing.quotations q
           JOIN billing.quotation_versions v ON v.quotation_id = q.id AND v.revision = q.revision
           JOIN billing.clients cl ON cl.id = q.client_id
           LEFT JOIN billing.document_numbers dn ON dn.quotation_id = q.id
          WHERE ($1::uuid IS NULL OR q.client_id = $1)
            AND ($2::text IS NULL OR (to_char(q.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), q.id::text) < ($2, $3))
          ORDER BY q.updated_at DESC, q.id DESC
          LIMIT $4`,
        [q.clientId ?? null, q.after?.[0] ?? null, q.after?.[1] ?? null, q.limit + 1],
      );
      const page = rows.rows.slice(0, q.limit);
      const last = page.at(-1);
      return {
        rows: page.map((r) => ({
          id: r.id,
          number: r.number,
          clientName: r.client_name,
          state: effective(r.state, r.valid_until, day),
          revision: r.revision,
          quoteDate: r.quote_date,
          validUntil: r.valid_until,
          currency: r.currency,
          total: r.total,
          invoiceId: r.converted_invoice_id,
          updatedAt: iso(r.updated_at) ?? '',
        })),
        next:
          rows.rows.length > q.limit && last !== undefined
            ? ([last.k, last.id] as [string, string])
            : null,
      };
    },

    async create(f: Fields, key: string, actor: Actor) {
      return withTransaction(pool, async (c) => {
        const r = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'quotation.create',
            key,
            hash: requestHash({ route: 'POST /quotations', body: f }),
          },
          async () => {
            const client = (
              await c.query<{ archived: boolean }>(
                'SELECT archived_at IS NOT NULL AS archived FROM billing.clients WHERE id = $1 FOR UPDATE',
                [f.clientId],
              )
            ).rows[0];
            if (client === undefined)
              throw fieldError('body.clientId', 'not_found', 'This client does not exist');
            if (client.archived)
              throw fieldError('body.clientId', 'archived', 'This client is archived');
            const q = await c.query<{ id: string }>(
              'INSERT INTO billing.quotations (client_id, created_by) VALUES ($1, $2) RETURNING id',
              [f.clientId, actor.userId],
            );
            const id = q.rows[0]?.id ?? '';
            const v = await c.query<{ id: string }>(
              `INSERT INTO billing.quotation_versions (quotation_id, revision, registration_id, quote_date, valid_until, currency)
               VALUES ($1, 1, $2, $3, $4, $5) RETURNING id`,
              [id, f.registrationId, f.quoteDate, f.validUntil, f.currency],
            );
            await writeVersion(c, v.rows[0]?.id ?? '', f);
            await audit(c, {
              actorId: actor.userId,
              action: 'quotation.drafted',
              entityType: 'quotation',
              entityId: id,
              requestId: actor.requestId,
            });
            return { status: 201, body: { id }, resourceId: id };
          },
        );
        return r.resourceId ?? '';
      });
    },

    /** Edits the draft, or starts a new revision of a shared/accepted/declined quote. */
    async update(id: string, input: z.output<typeof QuoteUpdate>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const q = await lockQuote(c, id);
        assertRevision(q.revision, input.expectedRevision);
        if (q.state === 'CONVERTED')
          throw fieldError(
            'body',
            'converted',
            'This quotation was converted to an invoice and is final',
          );
        if (input.clientId !== q.client_id)
          throw fieldError(
            'body.clientId',
            'immutable',
            'A quotation keeps its client; start a new one instead',
          );
        const { expectedRevision: _, ...fields } = input;
        if (q.state === 'DRAFT') {
          await writeVersion(c, q.version_id, fields);
          await c.query('UPDATE billing.quotations SET updated_at = now() WHERE id = $1', [id]);
        } else {
          await c.query(
            `UPDATE billing.quotations SET state = 'DRAFT', revision = revision + 1 WHERE id = $1`,
            [id],
          );
          const v = await c.query<{ id: string }>(
            `INSERT INTO billing.quotation_versions (quotation_id, revision, registration_id, quote_date, valid_until, currency)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [
              id,
              q.revision + 1,
              fields.registrationId,
              fields.quoteDate,
              fields.validUntil,
              fields.currency,
            ],
          );
          await writeVersion(c, v.rows[0]?.id ?? '', fields);
        }
        await audit(c, {
          actorId: actor.userId,
          action: q.state === 'DRAFT' ? 'quotation.updated' : 'quotation.revised',
          entityType: 'quotation',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: q.state === 'DRAFT' ? q.revision : q.revision + 1 },
        });
      });
    },

    /** Freezes the current version, numbers the quote on first share. */
    async share(id: string, input: z.output<typeof QuoteCommand>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const q = await lockQuote(c, id);
        assertRevision(q.revision, input.expectedRevision);
        if (q.state !== 'DRAFT')
          throw fieldError('body', 'not_draft', 'Only a draft can be shared');
        if (q.valid_until < (await today(c)))
          throw fieldError(
            'body.validUntil',
            'expired',
            'The validity date has passed; change it before sharing',
          );
        const f = await versionFields(c, q.version_id, q.client_id);
        const totals = (
          await c.query<{ totals: unknown }>(
            'SELECT totals FROM billing.quotation_versions WHERE id = $1',
            [q.version_id],
          )
        ).rows[0]?.totals;
        if (totals === null || totals === undefined)
          throw fieldError(
            'body',
            'incomplete',
            'The quotation cannot be totalled yet: check every line',
          );
        let number = (
          await c.query<{ number: string }>(
            'SELECT number FROM billing.document_numbers WHERE quotation_id = $1',
            [id],
          )
        ).rows[0]?.number;
        if (number === undefined) {
          const fy = financialYearOf(q.quote_date);
          const sq = (
            await c.query<{ id: string; prefix: string; padding: number; next_value: string }>(
              `SELECT id, prefix, padding, next_value::text FROM billing.invoice_sequences
                WHERE registration_id = $1 AND document_type = 'QUOTATION' AND financial_year = $2 FOR UPDATE`,
              [q.registration_id, fy],
            )
          ).rows[0];
          if (sq === undefined)
            throw fieldError(
              'body',
              'no_sequence',
              `There is no quotation number sequence for financial year ${fy}. An administrator can add one in Settings → Numbering.`,
            );
          const ordinal = Number(sq.next_value);
          const problem = documentNumberProblem(sq.prefix, ordinal, sq.padding);
          if (problem !== null) throw fieldError('body', 'number_format', problem);
          number = formatDocumentNumber(sq.prefix, ordinal, sq.padding);
          await c.query(
            'UPDATE billing.invoice_sequences SET next_value = next_value + 1 WHERE id = $1',
            [sq.id],
          );
          await c.query(
            `INSERT INTO billing.document_numbers (sequence_id, registration_id, financial_year, ordinal, number, state, quotation_id)
             VALUES ($1, $2, $3, $4, $5, 'ISSUED', $6)`,
            [sq.id, q.registration_id, fy, ordinal, number, id],
          );
        }
        const client = (
          await c.query<{ name: string }>('SELECT name FROM billing.clients WHERE id = $1', [
            q.client_id,
          ])
        ).rows[0]?.name;
        const snapshot = {
          schemaVersion: 1,
          kind: 'QUOTATION',
          number,
          revision: q.revision,
          client,
          ...f,
          totals,
        };
        await c.query(
          'UPDATE billing.quotation_versions SET snapshot = $2, shared_at = now() WHERE id = $1',
          [
            q.version_id,
            JSON.stringify({
              ...snapshot,
              hash: createHash('sha256').update(canonicalJson(snapshot)).digest('hex'),
            }),
          ],
        );
        await c.query(`UPDATE billing.quotations SET state = 'SHARED' WHERE id = $1`, [id]);
        await audit(c, {
          actorId: actor.userId,
          action: 'quotation.shared',
          entityType: 'quotation',
          entityId: id,
          requestId: actor.requestId,
          summary: { number, revision: q.revision },
        });
      });
    },

    /** Records the client's acceptance of an exact revision, with evidence. */
    async accept(id: string, input: z.output<typeof QuoteAcceptInput>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const q = await lockQuote(c, id);
        const day = await today(c);
        if (q.state !== 'SHARED')
          throw fieldError('body', 'not_shared', 'Only a shared quotation can be accepted');
        if (input.revision !== q.revision)
          throw fieldError(
            'body.revision',
            'stale_revision',
            `Revision ${String(input.revision)} is not the current one (${String(q.revision)}); the client must accept the current revision`,
          );
        if (q.valid_until < day) throw fieldError('body', 'expired', 'This quotation has expired');
        if (input.acceptedOn > day)
          throw fieldError(
            'body.acceptedOn',
            'future',
            'The acceptance date cannot be in the future',
          );
        if (input.acceptedOn < q.quote_date)
          throw fieldError(
            'body.acceptedOn',
            'before_quote',
            'The acceptance date is before the quotation date',
          );
        await c.query(
          `UPDATE billing.quotations SET state = 'ACCEPTED', accepted_revision = revision, accepted_on = $2, accepted_at = now(),
                  accepted_by = $3, acceptance_reference = $4, acceptance_evidence_id = $5 WHERE id = $1`,
          [id, input.acceptedOn, actor.userId, input.reference, input.evidenceId ?? null],
        );
        await audit(c, {
          actorId: actor.userId,
          action: 'quotation.accepted',
          entityType: 'quotation',
          entityId: id,
          requestId: actor.requestId,
          summary: { revision: q.revision, reference: input.reference },
        });
      });
    },

    async decline(id: string, input: z.output<typeof QuoteDeclineInput>, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const q = await lockQuote(c, id);
        assertRevision(q.revision, input.expectedRevision);
        if (q.state !== 'SHARED')
          throw fieldError('body', 'not_shared', 'Only a shared quotation can be declined');
        await c.query(
          `UPDATE billing.quotations SET state = 'DECLINED', declined_reason = $2 WHERE id = $1`,
          [id, input.reason],
        );
        await audit(c, {
          actorId: actor.userId,
          action: 'quotation.declined',
          entityType: 'quotation',
          entityId: id,
          requestId: actor.requestId,
        });
      });
    },

    /** TX-04: one linked draft invoice; a retry (any key) returns the same draft. */
    async convert(id: string, key: string, actor: Actor): Promise<string> {
      return withTransaction(pool, async (c) => {
        const r = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'quotation.convert',
            key,
            hash: requestHash({ route: 'POST /quotations/:id/convert', resourceId: id, body: {} }),
          },
          async () => {
            const q = await lockQuote(c, id);
            if (q.state === 'CONVERTED' && q.converted_invoice_id !== null)
              return {
                status: 200,
                body: { invoiceId: q.converted_invoice_id },
                resourceId: q.converted_invoice_id,
              };
            if (q.state !== 'ACCEPTED')
              throw fieldError(
                'body',
                'not_accepted',
                'Only an accepted quotation can be converted',
              );
            if (q.valid_until < (await today(c)))
              throw fieldError('body', 'expired', 'This quotation has expired');
            const f = await versionFields(c, q.version_id, q.client_id);
            const invoiceId = await invoices.create(c, draftOf(f), actor.userId, actor.requestId);
            await c.query(
              'UPDATE billing.invoices SET source_quote_version_id = $2 WHERE id = $1',
              [invoiceId, q.version_id],
            );
            await c.query(
              `UPDATE billing.quotations SET state = 'CONVERTED', converted_invoice_id = $2 WHERE id = $1`,
              [id, invoiceId],
            );
            await audit(c, {
              actorId: actor.userId,
              action: 'quotation.converted',
              entityType: 'quotation',
              entityId: id,
              requestId: actor.requestId,
              summary: { invoiceId, revision: q.revision },
            });
            return { status: 201, body: { invoiceId }, resourceId: invoiceId };
          },
        );
        return r.resourceId ?? '';
      });
    },
  };
}

export function registerQuoteRoutes(
  router: Router,
  deps: { pool: pg.Pool; invoices: InvoiceRepository; logger: Logger; cursorSecret: string },
) {
  const service = createQuoteService(deps.pool, deps.invoices);
  const { logger, cursorSecret } = deps;
  const actorOf = (res: Response) => ({
    userId: principalOf(res).userId,
    requestId: requestIdOf(res),
  });
  const send = (res: Response, data: z.input<typeof Quote>, status = 200) => {
    sendContract(res, logger, dataEnvelope(Quote), { data, requestId: requestIdOf(res) }, status);
  };
  const manage = requirePermission('quotation.manage');

  router.get('/quotations', manage, async (req, res) => {
    const q = parseRequest(QuoteQuery, 'query', req.query);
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
    sendContract(res, logger, listEnvelope(QuoteSummary), {
      data: result.rows,
      nextCursor:
        result.next === null ? null : encodeCursor({ after: result.next }, filters, cursorSecret),
      requestId: requestIdOf(res),
    });
  });
  router.post('/quotations', manage, async (req, res) => {
    const key = idempotencyKeyOf(req);
    const body = parseRequest(QuoteInput, 'body', req.body);
    const id = await service.create(body, key, actorOf(res));
    send(res, await service.get(id), 201);
  });
  router.get('/quotations/:id', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, await service.get(id));
  });
  router.patch('/quotations/:id', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    await service.update(id, parseRequest(QuoteUpdate, 'body', req.body), actorOf(res));
    send(res, await service.get(id));
  });
  router.post('/quotations/:id/share', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    await service.share(id, parseRequest(QuoteCommand, 'body', req.body), actorOf(res));
    send(res, await service.get(id));
  });
  router.post('/quotations/:id/accept', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    await service.accept(id, parseRequest(QuoteAcceptInput, 'body', req.body), actorOf(res));
    send(res, await service.get(id));
  });
  router.post('/quotations/:id/decline', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    await service.decline(id, parseRequest(QuoteDeclineInput, 'body', req.body), actorOf(res));
    send(res, await service.get(id));
  });
  router.post(
    '/quotations/:id/convert',
    manage,
    requirePermission('invoice.create'),
    async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const key = idempotencyKeyOf(req);
      await service.convert(id, key, actorOf(res));
      send(res, await service.get(id));
    },
  );
}
