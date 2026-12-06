import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Logger } from '@billing/shared';
import type { ObjectStore } from '@billing/shared/server';
import { DownloadLink, InvoiceDocument, dataEnvelope } from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { audit, iso, withTransaction } from '../lib/db.js';
import { queuePdf } from './lifecycle.js';

/**
 * Invoice documents (IMP-19; SRS-005 §09 SR-07.2–3):
 * - list PDF generations and their state (never part of the invoice lifecycle);
 * - regenerate after a failure: a new generation from the SAME snapshot, never a new
 *   invoice or number; a ready PDF is never overwritten;
 * - download: the caller is authorized, then receives a link signed for 5 minutes. The
 *   link itself (public route) proves authorization; no public object paths exist.
 */
export const LINK_TTL_SECONDS = 300;

const IdParams = z.strictObject({ id: z.uuid() });
const TokenParams = z.strictObject({ token: z.string().min(10).max(400) });
const requestIdOf = (res: Response) => String(res.locals.requestId);

export function signDownload(documentId: string, expiresAt: number, secret: string): string {
  const body = Buffer.from(JSON.stringify({ d: documentId, e: expiresAt })).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(`download:${body}`).digest('base64url')}`;
}

export function verifyDownload(token: string, secret: string, now = Date.now()): string | null {
  const [body, sig] = token.split('.');
  if (body === undefined || sig === undefined) return null;
  const expected = createHmac('sha256', secret).update(`download:${body}`).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      d?: unknown;
      e?: unknown;
    };
    if (typeof p.d !== 'string' || typeof p.e !== 'number' || p.e < now) return null;
    return p.d;
  } catch {
    return null;
  }
}

export function registerDocumentRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger; secret: string; now?: () => number },
): void {
  const { pool, logger, secret } = deps;
  const now = deps.now ?? Date.now;

  router.get('/invoices/:id/documents', requirePermission('invoice.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const r = await pool.query<{
      id: string;
      generation: number;
      status: z.output<typeof InvoiceDocument>['status'];
      size_bytes: string | null;
      error_code: string | null;
      created_at: Date;
      ready_at: Date | null;
    }>(
      `SELECT id, generation, status, size_bytes::text, error_code, created_at, ready_at
         FROM billing.documents WHERE invoice_id = $1 AND kind = 'INVOICE_PDF' ORDER BY generation DESC`,
      [id],
    );
    sendContract(res, logger, dataEnvelope(z.array(InvoiceDocument)), {
      data: r.rows.map((d) => ({
        id: d.id,
        generation: d.generation,
        status: d.status,
        sizeBytes: d.size_bytes === null ? null : Number(d.size_bytes),
        errorCode: d.error_code,
        createdAt: iso(d.created_at) ?? '',
        readyAt: iso(d.ready_at),
      })),
      requestId: requestIdOf(res),
    });
  });

  router.post(
    '/invoices/:id/documents/regenerate',
    requirePermission('invoice.issue'),
    async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const generation = await withTransaction(pool, async (c) => {
        const inv = await c.query<{ state: string }>(
          'SELECT state FROM billing.invoices WHERE id = $1 FOR UPDATE',
          [id],
        );
        const state = inv.rows[0]?.state;
        if (state === undefined) throw new ApiError('NOT_FOUND');
        if (state !== 'ISSUED' && state !== 'CANCELLED')
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              { path: 'body', code: 'not_issued', message: 'PDFs exist only for issued invoices' },
            ],
          });
        const latest = await c.query<{ generation: number; status: string }>(
          `SELECT generation, status FROM billing.documents WHERE invoice_id = $1 AND kind = 'INVOICE_PDF' ORDER BY generation DESC LIMIT 1`,
          [id],
        );
        const last = latest.rows[0];
        if (last !== undefined && last.status !== 'FAILED')
          throw new ApiError('VALIDATION_FAILED', {
            fields: [
              {
                path: 'body',
                code: 'not_failed',
                message: 'Only a failed PDF can be generated again',
              },
            ],
          });
        const next = (last?.generation ?? 0) + 1;
        await queuePdf(c, id, next, requestIdOf(res));
        await audit(c, {
          actorId: principalOf(res).userId,
          action: 'document.regenerate_requested',
          entityType: 'invoice',
          entityId: id,
          requestId: requestIdOf(res),
          summary: { generation: next },
        });
        return next;
      });
      sendContract(
        res,
        logger,
        dataEnvelope(z.strictObject({ generation: z.int() })),
        { data: { generation }, requestId: requestIdOf(res) },
        202,
      );
    },
  );

  router.post('/documents/:id/link', requirePermission('invoice.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const d = await pool.query<{ status: string; invoice_id: string | null }>(
      'SELECT status, invoice_id FROM billing.documents WHERE id = $1',
      [id],
    );
    const row = d.rows[0];
    if (row === undefined || row.invoice_id === null) throw new ApiError('NOT_FOUND');
    if (row.status !== 'READY')
      throw new ApiError('VALIDATION_FAILED', {
        fields: [{ path: 'body', code: 'not_ready', message: 'The PDF is not ready yet' }],
      });
    const expiresAt = now() + LINK_TTL_SECONDS * 1000;
    await audit(pool, {
      actorId: principalOf(res).userId,
      action: 'document.download_link',
      entityType: 'document',
      entityId: id,
      requestId: requestIdOf(res),
      summary: { invoiceId: row.invoice_id },
    });
    sendContract(res, logger, dataEnvelope(DownloadLink), {
      data: {
        url: `/api/v1/files/${signDownload(id, expiresAt, secret)}`,
        expiresAt: new Date(expiresAt).toISOString(),
      },
      requestId: requestIdOf(res),
    });
  });
}

/** Public: the signed token is the authorization. Expired, forged or unknown → 404. */
export function registerFileRoute(
  router: Router,
  deps: { pool: pg.Pool; store: ObjectStore | null; secret: string; now?: () => number },
): void {
  router.get('/files/:token', async (req, res) => {
    const { token } = parseRequest(TokenParams, 'params', req.params);
    const documentId = verifyDownload(token, deps.secret, (deps.now ?? Date.now)());
    if (documentId === null || deps.store === null) throw new ApiError('NOT_FOUND');
    const d = await deps.pool.query<{
      object_key: string | null;
      mime: string | null;
      sha256: string | null;
      number: string | null;
    }>(
      `SELECT d.object_key, d.mime, d.sha256, dn.number FROM billing.documents d
         LEFT JOIN billing.document_numbers dn ON dn.invoice_id = d.invoice_id
        WHERE d.id = $1 AND d.status = 'READY'`,
      [documentId],
    );
    const row = d.rows[0];
    if (row === undefined || row.object_key === null) throw new ApiError('NOT_FOUND');
    const bytes = await deps.store.get(row.object_key);
    const filename = `${(row.number ?? 'invoice').replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;
    res.setHeader('Content-Type', row.mime ?? 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (row.sha256 !== null) res.setHeader('ETag', `"${row.sha256}"`);
    res.status(200).end(Buffer.from(bytes));
  });
}
