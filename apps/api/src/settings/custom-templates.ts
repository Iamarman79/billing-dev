import {
  bundledFontCss,
  checkCustomTemplate,
  renderCustomTemplate,
  sampleInvoice,
} from '@billing/invoice-templates';
import type { CustomTemplateFormat } from '@billing/invoice-templates';
import type { Logger } from '@billing/shared';
import {
  ActivateTemplateInput,
  CustomTemplateInput,
  CustomTemplateSource,
  CustomTemplateSourceInput,
  CustomTemplates,
  TemplatePreview,
  dataEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import { toTemplateBranding, currentBranding } from '../branding/branding.js';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission, requireRecentAuth } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { type Db, audit, withTransaction } from '../lib/db.js';

/**
 * Uploaded invoice templates (HTML or static SVG). Admins upload a version (checked
 * here: static content, known placeholders only), preview it with sample data, then
 * activate it for new invoices. Versions and activations are immutable; issuing
 * freezes the active template in the snapshot.
 */
interface Row {
  id: string;
  version: number;
  name: string;
  format: CustomTemplateFormat;
  source: string;
  content_hash: string;
  line_slots: number | null;
  created_at: Date;
}
const requestIdOf = (res: Response) => String(res.locals.requestId);

/** The active uploaded template, or undefined for the built-in one. */
export async function activeCustomTemplate(c: Db): Promise<Row | undefined> {
  return (
    await c.query<Row>(
      `SELECT t.* FROM (SELECT custom_template_id FROM billing.custom_template_activations ORDER BY seq DESC LIMIT 1) a
         JOIN billing.custom_templates t ON t.id = a.custom_template_id`,
    )
  ).rows[0];
}

function checked(format: CustomTemplateFormat, source: string) {
  const r = checkCustomTemplate(format, source);
  if (!r.ok)
    throw new ApiError('VALIDATION_FAILED', {
      fields: r.errors.map((message) => ({
        path: 'body.source',
        code: 'invalid_template',
        message,
      })),
    });
  return r;
}

export function registerCustomTemplateRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger },
): void {
  const { pool, logger } = deps;
  const manage = requirePermission('settings.manage');
  let fontCss: string | null = null;

  const list = async (c: Db) => {
    const active = await activeCustomTemplate(c);
    const rows = (
      await c.query<Row>('SELECT * FROM billing.custom_templates ORDER BY version DESC')
    ).rows;
    return {
      activeId: active?.id ?? null,
      templates: rows.map((r) => ({
        id: r.id,
        version: r.version,
        name: r.name,
        format: r.format,
        lineSlots: r.line_slots,
        active: r.id === active?.id,
        uploadedAt: r.created_at.toISOString(),
      })),
    };
  };

  router.get('/settings/templates', manage, async (_req, res) => {
    sendContract(res, logger, dataEnvelope(CustomTemplates), {
      data: await list(pool),
      requestId: requestIdOf(res),
    });
  });

  router.get('/settings/templates/:id', manage, async (req, res) => {
    const id = String(req.params.id);
    const r = /^[0-9a-f-]{36}$/i.test(id)
      ? (await pool.query<Row>('SELECT * FROM billing.custom_templates WHERE id = $1', [id]))
          .rows[0]
      : undefined;
    if (r === undefined) throw new ApiError('NOT_FOUND');
    const active = await activeCustomTemplate(pool);
    sendContract(res, logger, dataEnvelope(CustomTemplateSource), {
      data: {
        id: r.id,
        version: r.version,
        name: r.name,
        format: r.format,
        lineSlots: r.line_slots,
        active: r.id === active?.id,
        uploadedAt: r.created_at.toISOString(),
        source: r.source,
      },
      requestId: requestIdOf(res),
    });
  });

  router.post('/settings/templates/preview', manage, async (req, res) => {
    const body = parseRequest(CustomTemplateSourceInput, 'body', req.body);
    checked(body.format, body.source);
    fontCss ??= bundledFontCss();
    const sample = sampleInvoice();
    let html: string;
    try {
      html = renderCustomTemplate(body.format, body.source, sample, {
        fontCss,
        logoDataUrl: toTemplateBranding(await currentBranding(pool)).logoDataUrl,
        watermark: 'PREVIEW',
      });
    } catch (e) {
      throw new ApiError('VALIDATION_FAILED', {
        fields: [{ path: 'body.source', code: 'invalid_template', message: (e as Error).message }],
      });
    }
    sendContract(res, logger, dataEnvelope(TemplatePreview), {
      data: { html, templateVersion: 0 },
      requestId: requestIdOf(res),
    });
  });

  router.post('/settings/templates', manage, requireRecentAuth(60), async (req, res) => {
    const body = parseRequest(CustomTemplateInput, 'body', req.body);
    const r = checked(body.format, body.source);
    const data = await withTransaction(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('billing.custom_templates'))");
      const saved = (
        await c.query<Row>(
          `INSERT INTO billing.custom_templates (version, name, format, source, content_hash, line_slots, uploaded_by)
           SELECT coalesce(max(version), 0) + 1, $1, $2, $3, $4, $5, $6 FROM billing.custom_templates
           RETURNING *`,
          [
            body.name,
            body.format,
            body.source,
            r.contentHash,
            r.lineSlots,
            principalOf(res).userId,
          ],
        )
      ).rows[0] as Row;
      await audit(c, {
        actorId: principalOf(res).userId,
        action: 'settings.template_uploaded',
        entityType: 'custom_template',
        entityId: saved.id,
        requestId: requestIdOf(res),
        summary: {
          version: saved.version,
          name: saved.name,
          format: saved.format,
          contentHash: saved.content_hash,
        },
      });
      return list(c);
    });
    sendContract(
      res,
      logger,
      dataEnvelope(CustomTemplates),
      { data, requestId: requestIdOf(res) },
      201,
    );
  });

  router.post('/settings/templates/activate', manage, requireRecentAuth(60), async (req, res) => {
    const body = parseRequest(ActivateTemplateInput, 'body', req.body);
    const data = await withTransaction(pool, async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('billing.custom_templates'))");
      if (body.templateId !== null) {
        const t = (
          await c.query('SELECT 1 FROM billing.custom_templates WHERE id = $1', [body.templateId])
        ).rowCount;
        if (t !== 1) throw new ApiError('NOT_FOUND');
      }
      await c.query(
        'INSERT INTO billing.custom_template_activations (custom_template_id, activated_by) VALUES ($1, $2)',
        [body.templateId, principalOf(res).userId],
      );
      await audit(c, {
        actorId: principalOf(res).userId,
        action: 'settings.template_activated',
        entityType: 'custom_template',
        entityId: body.templateId,
        requestId: requestIdOf(res),
        summary: { templateId: body.templateId, builtIn: body.templateId === null },
      });
      return list(c);
    });
    sendContract(res, logger, dataEnvelope(CustomTemplates), { data, requestId: requestIdOf(res) });
  });
}
