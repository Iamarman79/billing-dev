import {
  type Cadence,
  addDays,
  firstOccurrence,
  nextOccurrence,
  occurrenceOnOrAfter,
  parseDecimal,
  toFixed,
  upcoming,
} from '@billing/billing-engine';
import type { Logger } from '@billing/shared';
import {
  InvoiceDraftInput,
  OccurrenceResolve,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  Recurring,
  RecurringCommand,
  RecurringInput,
  RecurringQuery,
  RecurringRunResult,
  RecurringSummary,
  RecurringUpdate,
  dataEnvelope,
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
import { idempotencyKeyOf, requestHash, runIdempotent } from '../lib/idempotency.js';
import { localDate } from '../settings/repository.js';

/**
 * Recurring schedules, TX-04 (IMP-31; SRS-005 SR-13.1–2; BSD-006 §13, §18; AT-19):
 * - DRAFT → ACTIVE ↔ PAUSED → ARCHIVED; terms and lines are locked while active;
 * - each due date becomes ONE occurrence (unique schedule + date), created together with
 *   its draft invoice in one transaction; a repeated run finds the occurrence and does
 *   nothing more, so the schedule advances exactly once;
 * - drafts only: nothing here submits, approves or issues an invoice;
 * - the paused state is checked at execution time, under the schedule's row lock;
 * - a run more than MISSED_RUN_GRACE_DAYS late puts the occurrence in REVIEW instead of
 *   silently back-filling it; finance then generates or skips it (SRS-005 §12 default).
 */
export const MISSED_RUN_GRACE_DAYS = 3;
/** Safety cap on occurrences handled for one schedule in one run. */
const MAX_PER_RUN = 60;

const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });
const requestIdOf = (res: Response) => String(res.locals.requestId);
const IdParams = z.strictObject({ id: z.uuid() });
const OccurrenceParams = z.strictObject({ id: z.uuid(), occurrenceId: z.uuid() });
interface Actor {
  userId: string;
  requestId: string;
}
type Fields = z.output<typeof RecurringInput>;
type Draft = z.output<typeof InvoiceDraftInput>;
type State = z.output<typeof Recurring>['state'];

interface ScheduleRow {
  id: string;
  name: string;
  client_id: string;
  registration_id: string;
  state: State;
  revision: number;
  interval_unit: Cadence['unit'];
  interval_count: number;
  anchor_day: number | null;
  timezone: string;
  start_date: string;
  end_date: string | null;
  next_run_date: string | null;
  currency: string;
  mode: string | null;
  place_of_supply: string | null;
  terms_days: number;
  notes: string | null;
  created_by: string;
}
const SCHEDULE_COLUMNS = `id, name, client_id, registration_id, state, revision, interval_unit, interval_count, anchor_day,
  timezone, start_date::text, end_date::text, next_run_date::text, currency, mode, place_of_supply, terms_days, notes, created_by`;

const cadenceOf = (s: Pick<ScheduleRow, 'interval_unit' | 'interval_count' | 'anchor_day'>) => ({
  unit: s.interval_unit,
  count: s.interval_count,
  anchorDay: s.anchor_day,
});

/** The schedule's anchor: an explicit day, or the start date's day for month/year cadences. */
function anchorFor(f: Pick<Fields, 'intervalUnit' | 'anchorDay' | 'startDate'>): number | null {
  if (f.intervalUnit !== 'MONTH' && f.intervalUnit !== 'YEAR') return null;
  return f.anchorDay ?? Number(f.startDate.slice(8, 10));
}

export interface RunSummary {
  runDate: string;
  created: number;
  review: number;
  failed: number;
  skipped: number;
}

export function createRecurringService(pool: pg.Pool, invoices: InvoiceRepository) {
  async function todayIn(c: Db, timezone: string): Promise<string> {
    // The database knows the IANA zones; an unknown one is a validation error.
    try {
      const r = await c.query<{ d: string }>(`SELECT (now() AT TIME ZONE $1)::date::text AS d`, [
        timezone,
      ]);
      return r.rows[0]?.d ?? localDate(new Date(), 'Asia/Kolkata');
    } catch {
      throw fieldError('body.timezone', 'unknown_timezone', 'Choose a valid time zone');
    }
  }

  async function checkTimezone(c: pg.PoolClient, timezone: string): Promise<void> {
    const ok = await c.query<{ ok: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = $1) AS ok',
      [timezone],
    );
    if (ok.rows[0]?.ok !== true)
      throw fieldError('body.timezone', 'unknown_timezone', 'Choose a valid time zone');
  }

  async function checkClient(c: Db, clientId: string, path = 'body.clientId'): Promise<void> {
    const client = (
      await c.query<{ archived: boolean }>(
        'SELECT archived_at IS NOT NULL AS archived FROM billing.clients WHERE id = $1',
        [clientId],
      )
    ).rows[0];
    if (client === undefined) throw fieldError(path, 'not_found', 'This client does not exist');
    if (client.archived) throw fieldError(path, 'archived', 'This client is archived');
  }

  async function lock(c: pg.PoolClient, id: string): Promise<ScheduleRow> {
    const s = (
      await c.query<ScheduleRow>(
        `SELECT ${SCHEDULE_COLUMNS} FROM billing.recurring_invoices WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (s === undefined) throw new ApiError('NOT_FOUND');
    return s;
  }

  async function writeItems(c: pg.PoolClient, id: string, f: Fields) {
    await c.query('DELETE FROM billing.recurring_invoice_items WHERE recurring_id = $1', [id]);
    for (const [i, l] of f.lines.entries()) {
      if (l.quantity === undefined || l.unitPrice === undefined)
        throw fieldError(
          `body.lines.${String(i)}.quantity`,
          'required',
          'Enter the quantity and price',
        );
      if (l.serviceId !== undefined) {
        const svc = (
          await c.query<{ archived: boolean }>(
            'SELECT archived_at IS NOT NULL AS archived FROM billing.services WHERE id = $1',
            [l.serviceId],
          )
        ).rows[0];
        if (svc === undefined || svc.archived)
          throw fieldError(
            `body.lines.${String(i)}.serviceId`,
            'inactive',
            'Choose an active service',
          );
      }
      await c.query(
        `INSERT INTO billing.recurring_invoice_items (recurring_id, position, service_id, description, sac_hsn, unit,
                quantity, unit_price, discount_kind, discount_input, tax_profile_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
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
  }

  async function itemsOf(c: Db, id: string) {
    const trim = (v: string) => toFixed(parseDecimal(v), 6).replace(/\.?0+$/, '');
    const r = await c.query<{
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
      `SELECT position, service_id, description, sac_hsn, unit, quantity::text, unit_price::text,
              discount_kind, discount_input::text, tax_profile_id
         FROM billing.recurring_invoice_items WHERE recurring_id = $1 ORDER BY position`,
      [id],
    );
    return r.rows.map((l) => ({
      position: l.position,
      serviceId: l.service_id,
      description: l.description,
      sacHsn: l.sac_hsn,
      unit: l.unit,
      quantity: trim(l.quantity),
      unitPrice: trim(l.unit_price),
      discount:
        l.discount_kind === null || l.discount_input === null
          ? null
          : { kind: l.discount_kind, value: trim(l.discount_input) },
      taxProfileId: l.tax_profile_id,
    }));
  }

  /** The schedule's content as an invoice draft dated for one occurrence. */
  async function draftFor(c: Db, s: ScheduleRow, date: string): Promise<Draft> {
    const lines = await itemsOf(c, s.id);
    return InvoiceDraftInput.parse({
      clientId: s.client_id,
      registrationId: s.registration_id,
      currency: s.currency,
      issueDate: date,
      dueDate: addDays(date, s.terms_days),
      ...(s.mode === null ? {} : { mode: s.mode }),
      ...(s.place_of_supply === null ? {} : { placeOfSupply: s.place_of_supply }),
      ...(s.notes === null ? {} : { notes: s.notes }),
      lines: lines.map((l) => ({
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

  /**
   * Try to create the occurrence's draft inside a savepoint. A failure (archived client,
   * withdrawn service…) rolls back only the attempt and is recorded on the occurrence.
   */
  async function attemptDraft(
    c: pg.PoolClient,
    s: ScheduleRow,
    occurrenceId: string,
    date: string,
    actor: Actor,
  ): Promise<{ invoiceId: string } | { code: string; summary: string }> {
    await c.query('SAVEPOINT occurrence_draft');
    try {
      const invoiceId = await invoices.create(
        c,
        await draftFor(c, s, date),
        actor.userId,
        actor.requestId,
      );
      await c.query('UPDATE billing.invoices SET source_occurrence_id = $2 WHERE id = $1', [
        invoiceId,
        occurrenceId,
      ]);
      await c.query(
        `UPDATE billing.recurring_occurrences
            SET status = 'DRAFT_CREATED', attempts = attempts + 1, error_code = NULL, error_summary = NULL
          WHERE id = $1`,
        [occurrenceId],
      );
      await c.query('RELEASE SAVEPOINT occurrence_draft');
      return { invoiceId };
    } catch (error) {
      await c.query('ROLLBACK TO SAVEPOINT occurrence_draft');
      const first = error instanceof ApiError ? error.fields[0] : undefined;
      const code =
        error instanceof ApiError ? (first?.code ?? error.code).slice(0, 100) : 'UNEXPECTED';
      const summary = (
        first?.message ??
        (error instanceof Error ? error.message : 'The draft could not be created')
      ).slice(0, 500);
      await c.query(
        `UPDATE billing.recurring_occurrences
            SET status = 'FAILED', attempts = attempts + 1, error_code = $2, error_summary = $3
          WHERE id = $1`,
        [occurrenceId, code, summary],
      );
      return { code, summary };
    }
  }

  /**
   * One schedule's due occurrences, in one transaction (TX-04: lock schedule → occurrence
   * → draft → advance). Returns counts; does nothing if the schedule is locked elsewhere,
   * paused, archived or not yet due.
   */
  async function runSchedule(id: string, sum: RunSummary, requestId: string): Promise<void> {
    await withTransaction(pool, async (c) => {
      const s = (
        await c.query<ScheduleRow>(
          `SELECT ${SCHEDULE_COLUMNS} FROM billing.recurring_invoices WHERE id = $1 FOR UPDATE SKIP LOCKED`,
          [id],
        )
      ).rows[0];
      if (s?.state !== 'ACTIVE' || s.next_run_date === null) return;
      const day = await todayIn(c, s.timezone);
      const actor = { userId: s.created_by, requestId };
      let next: string | null = s.next_run_date;
      for (let n = 0; n < MAX_PER_RUN && next !== null && next <= day; n += 1) {
        const date: string = next;
        if (s.end_date !== null && date > s.end_date) {
          next = null;
          break;
        }
        const missed = addDays(date, MISSED_RUN_GRACE_DAYS) < day;
        const inserted = await c.query<{ id: string }>(
          `INSERT INTO billing.recurring_occurrences (recurring_id, scheduled_date, schedule_revision, status, error_code, error_summary)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (recurring_id, scheduled_date) DO NOTHING RETURNING id`,
          [
            s.id,
            date,
            s.revision,
            missed ? 'REVIEW' : 'PENDING',
            missed ? 'MISSED_RUN' : null,
            missed
              ? `Not generated on ${date}; check whether this period should still be billed`
              : null,
          ],
        );
        const occurrenceId = inserted.rows[0]?.id;
        if (occurrenceId !== undefined) {
          if (missed) {
            sum.review += 1;
            await audit(c, {
              actorId: s.created_by,
              action: 'recurring.occurrence_review',
              entityType: 'recurring_invoice',
              entityId: s.id,
              requestId,
              summary: { scheduledDate: date, reason: 'MISSED_RUN' },
            });
          } else {
            const out = await attemptDraft(c, s, occurrenceId, date, actor);
            if ('invoiceId' in out) sum.created += 1;
            else sum.failed += 1;
            await audit(c, {
              actorId: s.created_by,
              action:
                'invoiceId' in out ? 'recurring.draft_generated' : 'recurring.occurrence_failed',
              entityType: 'recurring_invoice',
              entityId: s.id,
              requestId,
              summary:
                'invoiceId' in out
                  ? { scheduledDate: date, invoiceId: out.invoiceId }
                  : { scheduledDate: date, errorCode: out.code },
            });
          }
        }
        // Advance exactly once per date (a replayed date found the occurrence already there).
        next = nextOccurrence(date, cadenceOf(s));
        if (s.end_date !== null && next > s.end_date) next = null;
      }
      if (next === null) {
        await c.query(`UPDATE billing.recurring_invoices SET state = 'ARCHIVED' WHERE id = $1`, [
          s.id,
        ]);
        await audit(c, {
          actorId: s.created_by,
          action: 'recurring.ended',
          entityType: 'recurring_invoice',
          entityId: s.id,
          requestId,
          summary: { endDate: s.end_date },
        });
      } else if (next !== s.next_run_date) {
        await c.query('UPDATE billing.recurring_invoices SET next_run_date = $2 WHERE id = $1', [
          s.id,
          next,
        ]);
      }
    });
  }

  async function get(c: Db, id: string): Promise<z.input<typeof Recurring>> {
    const s = (
      await c.query<ScheduleRow & { client_name: string; author: string; updated_at: Date }>(
        `SELECT r.id, r.name, r.client_id, r.registration_id, r.state, r.revision, r.interval_unit, r.interval_count,
                r.anchor_day, r.timezone, r.start_date::text, r.end_date::text, r.next_run_date::text, r.currency, r.mode,
                r.place_of_supply, r.terms_days, r.notes, r.created_by, cl.name AS client_name,
                u.display_name AS author, r.updated_at
           FROM billing.recurring_invoices r
           JOIN billing.clients cl ON cl.id = r.client_id
           JOIN billing.users u ON u.id = r.created_by
          WHERE r.id = $1`,
        [id],
      )
    ).rows[0];
    if (s === undefined) throw new ApiError('NOT_FOUND');
    const occ = await c.query<{
      id: string;
      scheduled_date: string;
      schedule_revision: number;
      status: z.output<typeof Recurring>['occurrences'][number]['status'];
      attempts: number;
      error_code: string | null;
      error_summary: string | null;
      invoice_id: string | null;
      invoice_state: string | null;
      updated_at: Date;
    }>(
      `SELECT o.id, o.scheduled_date::text, o.schedule_revision, o.status, o.attempts, o.error_code, o.error_summary,
              i.id AS invoice_id, i.state AS invoice_state, o.updated_at
         FROM billing.recurring_occurrences o
         LEFT JOIN billing.invoices i ON i.source_occurrence_id = o.id
        WHERE o.recurring_id = $1
        ORDER BY o.scheduled_date DESC
        LIMIT 100`,
      [id],
    );
    let preview: string[] = [];
    if (s.state !== 'ARCHIVED') {
      const from = s.next_run_date ?? firstOccurrence(s.start_date, cadenceOf(s));
      preview = upcoming(from, cadenceOf(s), 6).filter(
        (d) => s.end_date === null || d <= s.end_date,
      );
    }
    return {
      id: s.id,
      name: s.name,
      client: { id: s.client_id, name: s.client_name },
      registrationId: s.registration_id,
      state: s.state,
      revision: s.revision,
      intervalUnit: s.interval_unit,
      intervalCount: s.interval_count,
      anchorDay: s.anchor_day,
      timezone: s.timezone,
      startDate: s.start_date,
      endDate: s.end_date,
      nextRunDate: s.next_run_date,
      upcoming: preview,
      currency: s.currency,
      mode: s.mode,
      placeOfSupply: s.place_of_supply,
      termsDays: s.terms_days,
      notes: s.notes,
      lines: await itemsOf(c, id),
      occurrences: occ.rows.map((o) => ({
        id: o.id,
        scheduledDate: o.scheduled_date,
        scheduleRevision: o.schedule_revision,
        status: o.status,
        attempts: o.attempts,
        errorCode: o.error_code,
        errorSummary: o.error_summary,
        invoiceId: o.invoice_id,
        invoiceState: o.invoice_state,
        updatedAt: iso(o.updated_at) ?? '',
      })),
      createdBy: s.author,
      updatedAt: iso(s.updated_at) ?? '',
    };
  }

  async function transition(
    id: string,
    expectedRevision: number,
    actor: Actor,
    change: (
      s: ScheduleRow,
      c: pg.PoolClient,
    ) => Promise<{ action: string; summary?: Record<string, unknown> }>,
  ) {
    await withTransaction(pool, async (c) => {
      const s = await lock(c, id);
      assertRevision(s.revision, expectedRevision);
      const { action, summary } = await change(s, c);
      await audit(c, {
        actorId: actor.userId,
        action,
        entityType: 'recurring_invoice',
        entityId: id,
        requestId: actor.requestId,
        ...(summary === undefined ? {} : { summary }),
      });
    });
  }

  async function lockOccurrence(c: pg.PoolClient, scheduleId: string, occurrenceId: string) {
    const s = await lock(c, scheduleId);
    const o = (
      await c.query<{
        id: string;
        status: string;
        scheduled_date: string;
        invoice_id: string | null;
      }>(
        `SELECT o.id, o.status, o.scheduled_date::text, i.id AS invoice_id
           FROM billing.recurring_occurrences o
           LEFT JOIN billing.invoices i ON i.source_occurrence_id = o.id
          WHERE o.id = $1 AND o.recurring_id = $2 FOR UPDATE OF o`,
        [occurrenceId, scheduleId],
      )
    ).rows[0];
    if (o === undefined) throw new ApiError('NOT_FOUND');
    return { s, o };
  }

  return {
    get: (id: string) => get(pool, id),

    async list(q: { state?: State; clientId?: string; limit: number; after?: [string, string] }) {
      const rows = await pool.query<{
        id: string;
        name: string;
        client_name: string;
        state: State;
        revision: number;
        interval_unit: Cadence['unit'];
        interval_count: number;
        timezone: string;
        next_run_date: string | null;
        currency: string;
        attention: number;
        updated_at: Date;
        k: string;
      }>(
        `SELECT r.id, r.name, cl.name AS client_name, r.state, r.revision, r.interval_unit, r.interval_count, r.timezone,
                r.next_run_date::text, r.currency, r.updated_at,
                (SELECT count(*)::int FROM billing.recurring_occurrences o
                  WHERE o.recurring_id = r.id AND o.status IN ('FAILED', 'REVIEW')) AS attention,
                to_char(r.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS k
           FROM billing.recurring_invoices r
           JOIN billing.clients cl ON cl.id = r.client_id
          WHERE ($1::text IS NULL OR r.state = $1)
            AND ($2::uuid IS NULL OR r.client_id = $2)
            AND ($3::text IS NULL OR (to_char(r.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), r.id::text) < ($3, $4))
          ORDER BY r.updated_at DESC, r.id DESC
          LIMIT $5`,
        [
          q.state ?? null,
          q.clientId ?? null,
          q.after?.[0] ?? null,
          q.after?.[1] ?? null,
          q.limit + 1,
        ],
      );
      const page = rows.rows.slice(0, q.limit);
      const last = page.at(-1);
      return {
        rows: page.map((r) => ({
          id: r.id,
          name: r.name,
          clientName: r.client_name,
          state: r.state,
          revision: r.revision,
          intervalUnit: r.interval_unit,
          intervalCount: r.interval_count,
          timezone: r.timezone,
          nextRunDate: r.next_run_date,
          currency: r.currency,
          attention: r.attention,
          updatedAt: iso(r.updated_at) ?? '',
        })),
        next:
          rows.rows.length > q.limit && last !== undefined
            ? ([last.k, last.id] as [string, string])
            : null,
      };
    },

    async create(f: Fields, key: string, actor: Actor): Promise<string> {
      return withTransaction(pool, async (c) => {
        const r = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'recurring.create',
            key,
            hash: requestHash({ route: 'POST /recurring', body: f }),
          },
          async () => {
            await checkClient(c, f.clientId);
            await checkTimezone(c, f.timezone);
            const ins = await c.query<{ id: string }>(
              `INSERT INTO billing.recurring_invoices (client_id, registration_id, name, interval_unit, interval_count,
                      anchor_day, timezone, start_date, end_date, currency, mode, place_of_supply, terms_days, notes, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
              [
                f.clientId,
                f.registrationId,
                f.name,
                f.intervalUnit,
                f.intervalCount,
                anchorFor(f),
                f.timezone,
                f.startDate,
                f.endDate ?? null,
                f.currency,
                f.mode ?? null,
                f.placeOfSupply ?? null,
                f.termsDays,
                f.notes ?? null,
                actor.userId,
              ],
            );
            const id = ins.rows[0]?.id ?? '';
            await writeItems(c, id, f);
            await audit(c, {
              actorId: actor.userId,
              action: 'recurring.drafted',
              entityType: 'recurring_invoice',
              entityId: id,
              requestId: actor.requestId,
            });
            return { status: 201, body: { id }, resourceId: id };
          },
        );
        return r.resourceId ?? '';
      });
    },

    /** Edit a draft or paused schedule; an active one must be paused first. */
    async update(id: string, input: z.output<typeof RecurringUpdate>, actor: Actor) {
      const { expectedRevision, ...f } = input;
      await transition(id, expectedRevision, actor, async (s, c) => {
        if (s.state !== 'DRAFT' && s.state !== 'PAUSED')
          throw fieldError(
            'body',
            s.state === 'ACTIVE' ? 'active' : 'archived',
            s.state === 'ACTIVE'
              ? 'Pause the schedule before changing it'
              : 'An archived schedule cannot be changed',
          );
        if (f.clientId !== s.client_id)
          throw fieldError(
            'body.clientId',
            'immutable',
            'A schedule keeps its client; start a new one instead',
          );
        await checkTimezone(c, f.timezone);
        await c.query(
          `UPDATE billing.recurring_invoices
              SET revision = revision + 1, registration_id = $2, name = $3, interval_unit = $4, interval_count = $5,
                  anchor_day = $6, timezone = $7, start_date = $8, end_date = $9, currency = $10, mode = $11,
                  place_of_supply = $12, terms_days = $13, notes = $14
            WHERE id = $1`,
          [
            id,
            f.registrationId,
            f.name,
            f.intervalUnit,
            f.intervalCount,
            anchorFor(f),
            f.timezone,
            f.startDate,
            f.endDate ?? null,
            f.currency,
            f.mode ?? null,
            f.placeOfSupply ?? null,
            f.termsDays,
            f.notes ?? null,
          ],
        );
        await writeItems(c, id, f);
        return { action: 'recurring.updated', summary: { revision: s.revision + 1 } };
      });
    },

    /** DRAFT → ACTIVE, or PAUSED → ACTIVE (resume): next date is the first on or after today. */
    async activate(id: string, cmd: z.output<typeof RecurringCommand>, actor: Actor) {
      await transition(id, cmd.expectedRevision, actor, async (s, c) => {
        if (s.state !== 'DRAFT' && s.state !== 'PAUSED')
          throw fieldError(
            'body',
            'not_activatable',
            s.state === 'ACTIVE'
              ? 'The schedule is already active'
              : 'An archived schedule is final',
          );
        await checkClient(c, s.client_id, 'body');
        const lines = await itemsOf(c, id);
        if (lines.length === 0) throw fieldError('body.lines', 'required', 'Add at least one line');
        const day = await todayIn(c, s.timezone);
        const first = firstOccurrence(s.start_date, cadenceOf(s));
        const next = occurrenceOnOrAfter(first, day, cadenceOf(s));
        if (s.end_date !== null && next > s.end_date)
          throw fieldError('body', 'ended', 'The schedule has no dates left before its end date');
        await c.query(
          `UPDATE billing.recurring_invoices SET state = 'ACTIVE', next_run_date = $2 WHERE id = $1`,
          [id, next],
        );
        return {
          action: s.state === 'DRAFT' ? 'recurring.activated' : 'recurring.resumed',
          summary: { nextRunDate: next },
        };
      });
    },

    async pause(id: string, cmd: z.output<typeof RecurringCommand>, actor: Actor) {
      await transition(id, cmd.expectedRevision, actor, async (s, c) => {
        if (s.state !== 'ACTIVE')
          throw fieldError('body', 'not_active', 'Only an active schedule can be paused');
        await c.query(`UPDATE billing.recurring_invoices SET state = 'PAUSED' WHERE id = $1`, [id]);
        return { action: 'recurring.paused' };
      });
    },

    async archive(id: string, cmd: z.output<typeof RecurringCommand>, actor: Actor) {
      await transition(id, cmd.expectedRevision, actor, async (s, c) => {
        if (s.state === 'ARCHIVED')
          throw fieldError('body', 'archived', 'The schedule is already archived');
        await c.query(`UPDATE billing.recurring_invoices SET state = 'ARCHIVED' WHERE id = $1`, [
          id,
        ]);
        return { action: 'recurring.archived' };
      });
    },

    /**
     * Generate every due occurrence of every active schedule (or one schedule). Safe to run
     * concurrently and repeatedly: the occurrence key and row locks make it a no-op the
     * second time. Existing drafts are never touched.
     */
    async runDue(requestId: string, only?: string): Promise<RunSummary> {
      const sum: RunSummary = {
        runDate: localDate(new Date(), 'Asia/Kolkata'),
        created: 0,
        review: 0,
        failed: 0,
        skipped: 0,
      };
      const due = await pool.query<{ id: string }>(
        `SELECT id FROM billing.recurring_invoices
          WHERE state = 'ACTIVE' AND next_run_date <= (now() AT TIME ZONE timezone)::date
            AND ($1::uuid IS NULL OR id = $1)
          ORDER BY next_run_date, id`,
        [only ?? null],
      );
      for (const { id } of due.rows) await runSchedule(id, sum, requestId);
      return sum;
    },

    /** Generate (again) a FAILED or REVIEW occurrence: the same occurrence, one draft at most. */
    async retry(scheduleId: string, occurrenceId: string, key: string, actor: Actor) {
      return withTransaction(pool, async (c) => {
        const r = await runIdempotent(
          c,
          {
            actorId: actor.userId,
            operation: 'recurring.retry',
            key,
            hash: requestHash({
              route: 'POST /recurring/:id/occurrences/:occurrenceId/retry',
              resourceId: occurrenceId,
              body: {},
            }),
          },
          async () => {
            const { s, o } = await lockOccurrence(c, scheduleId, occurrenceId);
            if (o.invoice_id !== null)
              return { status: 200, body: { invoiceId: o.invoice_id }, resourceId: o.invoice_id };
            if (o.status !== 'FAILED' && o.status !== 'REVIEW')
              throw fieldError(
                'body',
                'not_retryable',
                'Only a failed or review occurrence can be generated',
              );
            if (s.state !== 'ACTIVE')
              throw fieldError(
                'body',
                'not_active',
                'Resume the schedule first: a paused or archived schedule creates no drafts',
              );
            const out = await attemptDraft(c, s, o.id, o.scheduled_date, actor);
            await audit(c, {
              actorId: actor.userId,
              action:
                'invoiceId' in out ? 'recurring.draft_generated' : 'recurring.occurrence_failed',
              entityType: 'recurring_invoice',
              entityId: s.id,
              requestId: actor.requestId,
              summary:
                'invoiceId' in out
                  ? { scheduledDate: o.scheduled_date, invoiceId: out.invoiceId, retry: true }
                  : { scheduledDate: o.scheduled_date, errorCode: out.code, retry: true },
            });
            if (!('invoiceId' in out)) throw fieldError('body', out.code, out.summary);
            return { status: 201, body: { invoiceId: out.invoiceId }, resourceId: out.invoiceId };
          },
        );
        return r.resourceId ?? '';
      });
    },

    /** Finance decides a FAILED or REVIEW occurrence should not be billed. */
    async skip(scheduleId: string, occurrenceId: string, reason: string, actor: Actor) {
      await withTransaction(pool, async (c) => {
        const { o } = await lockOccurrence(c, scheduleId, occurrenceId);
        if (o.status !== 'FAILED' && o.status !== 'REVIEW')
          throw fieldError(
            'body',
            'not_skippable',
            'Only a failed or review occurrence can be skipped',
          );
        await c.query(
          `UPDATE billing.recurring_occurrences SET status = 'SKIPPED', resolved_by = $2, error_summary = $3 WHERE id = $1`,
          [o.id, actor.userId, reason],
        );
        await audit(c, {
          actorId: actor.userId,
          action: 'recurring.occurrence_skipped',
          entityType: 'recurring_invoice',
          entityId: scheduleId,
          requestId: actor.requestId,
          summary: { scheduledDate: o.scheduled_date, reason },
        });
      });
    },
  };
}

export type RecurringService = ReturnType<typeof createRecurringService>;

export function registerRecurringRoutes(
  router: Router,
  deps: { service: RecurringService; logger: Logger; cursorSecret: string },
) {
  const { service, logger, cursorSecret } = deps;
  const actorOf = (res: Response) => ({
    userId: principalOf(res).userId,
    requestId: requestIdOf(res),
  });
  const send = (res: Response, data: z.input<typeof Recurring>, status = 200) => {
    sendContract(
      res,
      logger,
      dataEnvelope(Recurring),
      { data, requestId: requestIdOf(res) },
      status,
    );
  };
  const manage = requirePermission('recurring.manage');

  router.get('/recurring', manage, async (req, res) => {
    const q = parseRequest(RecurringQuery, 'query', req.query);
    const limit = q.limit === undefined ? PAGE_LIMIT_DEFAULT : Number(q.limit);
    if (limit < 1 || limit > PAGE_LIMIT_MAX)
      throw fieldError('query.limit', 'too_big', `Must be between 1 and ${String(PAGE_LIMIT_MAX)}`);
    const filters = { state: q.state ?? '', clientId: q.clientId ?? '' };
    let after: [string, string] | undefined;
    if (q.cursor !== undefined) {
      const [k, i] = decodeCursor(q.cursor, filters, cursorSecret).after;
      if (typeof k !== 'string' || typeof i !== 'string') throw new ApiError('VALIDATION_FAILED');
      after = [k, i];
    }
    const result = await service.list({
      ...(q.state === undefined ? {} : { state: q.state }),
      ...(q.clientId === undefined ? {} : { clientId: q.clientId }),
      limit,
      ...(after === undefined ? {} : { after }),
    });
    sendContract(res, logger, listEnvelope(RecurringSummary), {
      data: result.rows,
      nextCursor:
        result.next === null ? null : encodeCursor({ after: result.next }, filters, cursorSecret),
      requestId: requestIdOf(res),
    });
  });
  router.post('/recurring', manage, async (req, res) => {
    const key = idempotencyKeyOf(req);
    const id = await service.create(
      parseRequest(RecurringInput, 'body', req.body),
      key,
      actorOf(res),
    );
    send(res, await service.get(id), 201);
  });
  /** Generate due drafts now (the scheduler does the same on its own timer). */
  router.post('/recurring/run', manage, requirePermission('invoice.create'), async (_req, res) => {
    const sum = await service.runDue(requestIdOf(res));
    sendContract(res, logger, dataEnvelope(RecurringRunResult), {
      data: sum,
      requestId: requestIdOf(res),
    });
  });
  router.get('/recurring/:id', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, await service.get(id));
  });
  router.patch('/recurring/:id', manage, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    await service.update(id, parseRequest(RecurringUpdate, 'body', req.body), actorOf(res));
    send(res, await service.get(id));
  });
  for (const [path, op] of [
    ['activate', 'activate'],
    ['resume', 'activate'],
    ['pause', 'pause'],
    ['archive', 'archive'],
  ] as const) {
    router.post(`/recurring/:id/${path}`, manage, async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      await service[op](id, parseRequest(RecurringCommand, 'body', req.body), actorOf(res));
      send(res, await service.get(id));
    });
  }
  router.post(
    '/recurring/:id/occurrences/:occurrenceId/retry',
    manage,
    requirePermission('invoice.create'),
    async (req, res) => {
      const { id, occurrenceId } = parseRequest(OccurrenceParams, 'params', req.params);
      await service.retry(id, occurrenceId, idempotencyKeyOf(req), actorOf(res));
      send(res, await service.get(id));
    },
  );
  router.post('/recurring/:id/occurrences/:occurrenceId/skip', manage, async (req, res) => {
    const { id, occurrenceId } = parseRequest(OccurrenceParams, 'params', req.params);
    const { reason } = parseRequest(OccurrenceResolve, 'body', req.body);
    await service.skip(id, occurrenceId, reason, actorOf(res));
    send(res, await service.get(id));
  });
}

/**
 * The scheduler: runs `runDue` on a timer inside the API process. Every run is safe to
 * repeat or overlap (occurrence key + SKIP LOCKED), so several API instances may run it.
 */
export function startRecurringScheduler(
  service: RecurringService,
  logger: Logger,
  intervalMs: number,
): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sum = await service.runDue(`scheduler-${new Date().toISOString()}`);
      if (sum.created + sum.review + sum.failed > 0) logger.info('recurring run', { ...sum });
    } catch (error) {
      logger.error('recurring run failed', {
        errorName: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return () => {
    clearInterval(timer);
  };
}
