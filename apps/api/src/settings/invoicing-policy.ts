import type { Logger } from '@billing/shared';
import { STRICT_TAX_POLICY } from '@billing/tax-engine';
import { InvoicingPolicy, REAUTH_MAX_AGE_MINUTES, dataEnvelope } from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { principalOf, requirePermission, requireRecentAuth } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { audit, withTransaction } from '../lib/db.js';

/**
 * Settings → Invoicing: how strict international invoices are. Strict (GST export rules)
 * by default; administrators may relax single checks, e.g. for simple foreign invoices
 * with no Indian tax. GST invoices are never affected. Every change is audited.
 */
const requestIdOf = (res: Response) => String(res.locals.requestId);

export function registerInvoicingPolicyRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger },
) {
  const { pool, logger } = deps;
  const manage = requirePermission('settings.manage');
  const read = async () => {
    const r = await pool.query<{ international_policy: Record<string, boolean> | null }>(
      'SELECT international_policy FROM billing.company_settings',
    );
    return InvoicingPolicy.parse({
      ...STRICT_TAX_POLICY,
      ...(r.rows[0]?.international_policy ?? {}),
    });
  };
  router.get('/settings/invoicing-policy', manage, async (_req, res) => {
    sendContract(res, logger, dataEnvelope(InvoicingPolicy), {
      data: await read(),
      requestId: requestIdOf(res),
    });
  });
  router.put(
    '/settings/invoicing-policy',
    manage,
    requireRecentAuth(REAUTH_MAX_AGE_MINUTES),
    async (req, res) => {
      const body = parseRequest(InvoicingPolicy, 'body', req.body);
      const actor = principalOf(res).userId;
      await withTransaction(pool, async (c) => {
        const before = (
          await c.query<{ p: unknown }>(
            'SELECT international_policy AS p FROM billing.company_settings FOR UPDATE',
          )
        ).rows[0]?.p;
        await c.query(
          `UPDATE billing.company_settings SET international_policy = $1, revision = revision + 1,
                  updated_by = $2, updated_at = now()`,
          [JSON.stringify(body), actor],
        );
        await audit(c, {
          actorId: actor,
          action: 'settings.invoicing_policy_changed',
          entityType: 'company_settings',
          entityId: null,
          requestId: requestIdOf(res),
          summary: { before, after: body },
        });
      });
      sendContract(res, logger, dataEnvelope(InvoicingPolicy), {
        data: await read(),
        requestId: requestIdOf(res),
      });
    },
  );
}
