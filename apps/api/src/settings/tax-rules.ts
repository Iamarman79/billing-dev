import type { Logger } from '@billing/shared';
import {
  REAUTH_MAX_AGE_MINUTES,
  TaxRule,
  TaxRuleInput,
  dataEnvelope,
  listEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission, requireRecentAuth } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { audit, withTransaction } from '../lib/db.js';

/**
 * Settings → Tax rules (owner decision 2026-12-07). Administrators add exempt and foreign
 * VAT rules for non-GST and international invoices; each is approved when created (the
 * database still checks treatment, components and date overlaps) and can later be retired.
 * GST rules are not created here. The tax engine decides which rules fit which mode.
 */
const requestIdOf = (res: Response) => String(res.locals.requestId);
const IdParams = z.strictObject({ id: z.uuid() });
const fieldError = (path: string, code: string, message: string) =>
  new ApiError('VALIDATION_FAILED', { fields: [{ path, code, message }] });

const KIND = {
  EXEMPT_NON_GST: { jurisdiction: 'NON_GST', treatment: 'NON_GST' },
  EXEMPT_INTERNATIONAL: { jurisdiction: 'FOREIGN', treatment: 'OUT_OF_SCOPE' },
  FOREIGN_VAT: { jurisdiction: 'FOREIGN', treatment: 'FOREIGN_VAT' },
} as const;
/** Marks rules created on this screen (the only ones it may retire). */
const SOURCE = 'settings.tax-rules';

export const ruleKey = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

export function registerTaxRuleRoutes(router: Router, deps: { pool: pg.Pool; logger: Logger }) {
  const { pool, logger } = deps;
  const manage = requirePermission('settings.manage');
  const recent = requireRecentAuth(REAUTH_MAX_AGE_MINUTES);

  const one = async (id: string) => {
    const r = (await list(id))[0];
    if (r === undefined) throw new ApiError('NOT_FOUND');
    return r;
  };
  const list = async (id?: string) => {
    const r = await pool.query<{
      id: string;
      profile_key: string;
      version: number;
      jurisdiction: 'IN_GST' | 'NON_GST' | 'FOREIGN';
      treatment: string;
      summary: string | null;
      status: 'DRAFT' | 'APPROVED' | 'RETIRED';
      effective_from: string;
      effective_to: string | null;
      reason: string;
      source: string | null;
    }>(
      `SELECT p.id, p.profile_key, p.version, p.jurisdiction, p.treatment, p.status, p.reason,
              p.effective_from::text, p.effective_to::text, p.applicability->>'source' AS source,
              (SELECT string_agg(t.code || ' ' || trim(trailing '.' from trim(trailing '0' from t.rate::text)) || '%', ' + ' ORDER BY t.ordinal)
                 FROM billing.tax_profile_components t WHERE t.profile_id = p.id AND t.rate > 0) AS summary
         FROM billing.tax_profiles p
        WHERE p.document_type = 'INVOICE' AND ($1::uuid IS NULL OR p.id = $1)
        ORDER BY p.status = 'RETIRED', p.jurisdiction, p.profile_key, p.version`,
      [id ?? null],
    );
    return r.rows.map((p) => ({
      id: p.id,
      key: p.profile_key,
      version: p.version,
      jurisdiction: p.jurisdiction,
      treatment: p.treatment,
      summary: p.summary ?? 'No tax',
      status: p.status,
      effectiveFrom: p.effective_from,
      effectiveTo: p.effective_to,
      reason: p.reason,
      editable: p.source === SOURCE && p.status === 'APPROVED',
    }));
  };

  router.get('/settings/tax-rules', manage, async (_req, res) => {
    sendContract(res, logger, listEnvelope(TaxRule), {
      data: (await list()).slice(0, 100),
      nextCursor: null,
      requestId: requestIdOf(res),
    });
  });

  router.post('/settings/tax-rules', manage, recent, async (req, res) => {
    const body = parseRequest(TaxRuleInput, 'body', req.body);
    const actor = principalOf(res).userId;
    const key = ruleKey(body.name);
    const kind = KIND[body.kind];
    const id = await withTransaction(pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`billing.tax_profile:${key}`]);
      const prior = await c.query<{ status: string; version: number }>(
        'SELECT status, version FROM billing.tax_profiles WHERE profile_key = $1 ORDER BY version DESC',
        [key],
      );
      if (prior.rows.some((p) => p.status !== 'RETIRED'))
        throw fieldError(
          'body.name',
          'duplicate',
          'A rule with this name is in use. Retire it first or choose another name.',
        );
      const version = (prior.rows[0]?.version ?? 0) + 1;
      const created = await c.query<{ id: string }>(
        `INSERT INTO billing.tax_profiles (profile_key, version, jurisdiction, treatment, document_type,
                                           effective_from, reason, applicability, rounding_policy)
         VALUES ($1, $2, $3, $4, 'INVOICE', $5, $6, $7, 'HALF_UP_COMPONENT') RETURNING id`,
        [
          key,
          version,
          kind.jurisdiction,
          kind.treatment,
          body.effectiveFrom,
          body.reason,
          JSON.stringify({ source: SOURCE, kind: body.kind }),
        ],
      );
      const pid = created.rows[0]?.id ?? '';
      if (body.kind === 'FOREIGN_VAT')
        await c.query(
          `INSERT INTO billing.tax_profile_components (profile_id, code, rate, ordinal)
           VALUES ($1, 'FOREIGN_VAT', $2, 1)`,
          [pid, body.rate],
        );
      await c.query(
        `UPDATE billing.tax_profiles SET status = 'APPROVED', approved_by = $2, approved_at = now()
          WHERE id = $1`,
        [pid, actor],
      );
      await audit(c, {
        actorId: actor,
        action: 'settings.tax_rule_created',
        entityType: 'tax_profile',
        entityId: pid,
        requestId: requestIdOf(res),
        summary: { key, version, kind: body.kind, rate: body.rate ?? null },
      });
      return pid;
    });
    sendContract(
      res,
      logger,
      dataEnvelope(TaxRule),
      { data: await one(id), requestId: requestIdOf(res) },
      201,
    );
  });

  router.post('/settings/tax-rules/:id/retire', manage, recent, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const actor = principalOf(res).userId;
    await withTransaction(pool, async (c) => {
      const r = await c.query<{ status: string; source: string | null }>(
        `SELECT status, applicability->>'source' AS source FROM billing.tax_profiles WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = r.rows[0];
      if (row === undefined) throw new ApiError('NOT_FOUND');
      if (row.source !== SOURCE || row.status !== 'APPROVED')
        throw fieldError('body', 'not_retirable', 'Only active rules added here can be retired');
      await c.query(`UPDATE billing.tax_profiles SET status = 'RETIRED' WHERE id = $1`, [id]);
      await audit(c, {
        actorId: actor,
        action: 'settings.tax_rule_retired',
        entityType: 'tax_profile',
        entityId: id,
        requestId: requestIdOf(res),
        summary: {},
      });
    });
    sendContract(res, logger, dataEnvelope(TaxRule), {
      data: await one(id),
      requestId: requestIdOf(res),
    });
  });
}
