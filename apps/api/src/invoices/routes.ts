import type { Logger } from '@billing/shared';
import {
  InvoiceAction,
  InvoiceDraft,
  InvoiceDraftInput,
  InvoiceReasonAction,
  InvoiceDraftUpdate,
  InvoiceOptions,
  InvoicePreview,
  InvoiceQuery,
  InvoiceSummary,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  SubmitCheck,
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
import { withTransaction } from '../lib/db.js';
import { idempotencyKeyOf, requestHash, runIdempotent } from '../lib/idempotency.js';
import type { InvoiceLifecycle } from './lifecycle.js';
import type { InvoiceRepository } from './repository.js';

const IdParams = z.strictObject({ id: z.uuid() });
const requestIdOf = (res: Response) => String(res.locals.requestId);

/**
 * Invoice draft API (IMP-14; SR-04.1–3; AT-03/04/18). Everyone signed in reads (D03 #3);
 * Admin/Finance/Staff create and edit drafts; submit validation needs invoice.submit.
 * Submitting, approval and issue are IMP-17.
 */
export function registerInvoiceRoutes(
  router: Router,
  deps: {
    repo: InvoiceRepository;
    lifecycle: InvoiceLifecycle;
    pool: pg.Pool;
    logger: Logger;
    cursorSecret: string;
  },
): void {
  const { repo, lifecycle, pool, logger, cursorSecret } = deps;
  const send = <S extends z.ZodType>(res: Response, schema: S, data: z.input<S>, status = 200) => {
    sendContract(
      res,
      logger,
      dataEnvelope(schema),
      { data, requestId: requestIdOf(res) } as never,
      status,
    );
  };

  router.get('/invoices', requirePermission('invoice.read'), async (req, res) => {
    const q = parseRequest(InvoiceQuery, 'query', req.query);
    const limit = q.limit === undefined ? PAGE_LIMIT_DEFAULT : Number(q.limit);
    if (limit < 1 || limit > PAGE_LIMIT_MAX)
      throw new ApiError('VALIDATION_FAILED', {
        fields: [
          {
            path: 'query.limit',
            code: 'too_big',
            message: `Must be between 1 and ${String(PAGE_LIMIT_MAX)}`,
          },
        ],
      });
    const filters = { state: q.state ?? '', clientId: q.clientId ?? '' };
    let after: [string, string] | undefined;
    if (q.cursor !== undefined) {
      const [key, id] = decodeCursor(q.cursor, filters, cursorSecret).after;
      if (typeof key !== 'string' || typeof id !== 'string')
        throw new ApiError('VALIDATION_FAILED');
      after = [key, id];
    }
    const result = await repo.list({
      ...(q.state === undefined ? {} : { state: q.state }),
      ...(q.clientId === undefined ? {} : { clientId: q.clientId }),
      limit,
      ...(after === undefined ? {} : { after }),
    });
    sendContract(res, logger, listEnvelope(InvoiceSummary), {
      data: result.rows,
      nextCursor:
        result.next === null ? null : encodeCursor({ after: result.next }, filters, cursorSecret),
      requestId: requestIdOf(res),
    });
  });

  router.get('/invoices/options', requirePermission('invoice.create'), async (_req, res) => {
    send(res, InvoiceOptions, await repo.options());
  });

  // Before /invoices/:id so "preview" is not read as an id.
  router.post('/invoices/preview', requirePermission('invoice.create'), async (req, res) => {
    const body = parseRequest(InvoiceDraftInput, 'body', req.body);
    send(res, InvoicePreview, await repo.preview(body));
  });

  router.post('/invoices', requirePermission('invoice.create'), async (req, res) => {
    const key = idempotencyKeyOf(req);
    const body = parseRequest(InvoiceDraftInput, 'body', req.body);
    const actorId = principalOf(res).userId;
    const result = await withTransaction(pool, (c) =>
      runIdempotent(
        c,
        {
          actorId,
          operation: 'invoice.create_draft',
          key,
          hash: requestHash({ route: 'POST /invoices', body }),
        },
        async () => {
          const id = await repo.create(c, body, actorId, requestIdOf(res));
          return { status: 201, body: { id }, resourceId: id };
        },
      ),
    );
    // A replay returns the draft as it is now (it may have been edited since).
    send(res, InvoiceDraft, await repo.get(result.resourceId ?? ''), 201);
  });

  router.get('/invoices/:id', requirePermission('invoice.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, InvoiceDraft, await repo.get(id));
  });

  router.put('/invoices/:id', requirePermission('invoice.create'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const { expectedRevision, ...body } = parseRequest(InvoiceDraftUpdate, 'body', req.body);
    send(res, InvoiceDraft, await repo.update(id, body, expectedRevision));
  });

  // ---- Lifecycle (IMP-17; SR-06). Each returns the invoice as it now is. ------------
  const actorOf = (res: Response) => ({
    userId: principalOf(res).userId,
    requestId: requestIdOf(res),
    selfApprove: principalOf(res).permissions.has('document.approveown'),
  });
  router.post('/invoices/:id/submit', requirePermission('invoice.submit'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(InvoiceAction, 'body', req.body);
    await lifecycle.submit(id, body.expectedRevision, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });
  router.post('/invoices/:id/return', requirePermission('invoice.approve'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(InvoiceReasonAction, 'body', req.body);
    await lifecycle.returnToDraft(id, body.expectedRevision, body.reason, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });
  router.post('/invoices/:id/approve', requirePermission('invoice.approve'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(InvoiceAction, 'body', req.body);
    await lifecycle.approve(id, body.expectedRevision, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });
  router.post('/invoices/:id/reopen', requirePermission('invoice.approve'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(InvoiceReasonAction, 'body', req.body);
    await lifecycle.reopen(id, body.expectedRevision, body.reason, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });
  router.post('/invoices/:id/issue', requirePermission('invoice.issue'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const key = idempotencyKeyOf(req);
    const body = parseRequest(InvoiceAction, 'body', req.body);
    await lifecycle.issue(id, body.expectedRevision, key, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });
  router.post('/invoices/:id/cancel', requirePermission('invoice.cancel'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const key = idempotencyKeyOf(req);
    const body = parseRequest(InvoiceReasonAction, 'body', req.body);
    await lifecycle.cancel(id, body.expectedRevision, body.reason, key, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });

  router.post('/invoices/:id/discard', requirePermission('invoice.discard'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(InvoiceReasonAction, 'body', req.body);
    await lifecycle.discard(id, body.expectedRevision, body.reason, actorOf(res));
    send(res, InvoiceDraft, await repo.get(id));
  });

  router.post('/invoices/:id/validate', requirePermission('invoice.submit'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, SubmitCheck, await repo.submitCheck(id));
  });
}
