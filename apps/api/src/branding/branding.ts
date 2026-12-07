import {
  DEFAULT_BRANDING,
  TEMPLATE_VERSION,
  bundledFontCss,
  renderInvoiceHtml,
  sampleInvoice,
} from '@billing/invoice-templates';
import type { Branding as TemplateBranding } from '@billing/invoice-templates';
import type { Logger } from '@billing/shared';
import {
  Branding,
  BrandingInput,
  LOGO_MAX_BYTES,
  TemplatePreview,
  dataEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import type pg from 'pg';
import type { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission, requireRecentAuth } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import { type Db, audit, iso, withTransaction } from '../lib/db.js';

/**
 * Invoice branding (customizable template in Settings). Each save is a new immutable
 * version; issuing records the current version in the snapshot, so later changes never
 * alter issued PDFs. The logo is checked by its bytes (PNG/JPEG signature and size),
 * never trusted by its declared type.
 */
interface Row {
  id: string;
  version: number;
  accent_color: string;
  footer_text: string | null;
  show_sac_hsn: boolean;
  show_tax_summary: boolean;
  show_bank: boolean;
  logo_mime: string | null;
  logo_base64: string | null;
  created_at: Date;
}
const requestIdOf = (res: Response) => String(res.locals.requestId);

export function toTemplateBranding(row: Row | undefined): TemplateBranding {
  if (row === undefined) return DEFAULT_BRANDING;
  return {
    accentColor: row.accent_color,
    logoDataUrl:
      row.logo_mime === null || row.logo_base64 === null
        ? null
        : `data:${row.logo_mime};base64,${row.logo_base64}`,
    footerText: row.footer_text,
    showSacHsn: row.show_sac_hsn,
    showTaxSummary: row.show_tax_summary,
    showBank: row.show_bank,
  };
}

export async function currentBranding(c: Db): Promise<Row | undefined> {
  return (
    await c.query<Row>('SELECT * FROM billing.branding_versions ORDER BY version DESC LIMIT 1')
  ).rows[0];
}

/**
 * Validates a logo data URL by content: a static SVG of at most 256 KB.
 * Static means no scripts, event handlers, animation, embedded HTML,
 * external references or entity declarations. It is also only ever shown
 * through <img>, where browsers run no script and load nothing external.
 */
const SVG_FORBIDDEN: readonly [RegExp, string][] = [
  [/<!DOCTYPE|<!ENTITY/i, 'declarations'],
  [/<\s*script/i, 'scripts'],
  [/<\s*foreignObject/i, 'embedded HTML'],
  [/<\s*(iframe|embed|object|html|body)\b/i, 'embedded HTML'],
  [/<\s*(animate\w*|set)\b/i, 'animation'],
  [/\son[a-z]+\s*=/i, 'event handlers'],
  [/javascript:/i, 'scripts'],
  [/@import/i, 'external styles'],
  [/(?:xlink:)?href\s*=\s*["']\s*(?!#)/i, 'external links'],
  [/url\(\s*["']?\s*(?!#)/i, 'external references'],
];

export function checkLogo(dataUrl: string): { mime: 'image/svg+xml'; base64: string } {
  const m = /^data:image\/svg\+xml;base64,(.+)$/.exec(dataUrl);
  const bad = (message: string) =>
    new ApiError('VALIDATION_FAILED', {
      fields: [{ path: 'body.logoDataUrl', code: 'invalid_logo', message }],
    });
  if (m === null) throw bad('Upload a static SVG logo');
  const bytes = Buffer.from(m[1] ?? '', 'base64');
  if (bytes.byteLength === 0 || bytes.byteLength > LOGO_MAX_BYTES)
    throw bad('The logo must be 256 KB or smaller');
  const text = bytes.toString('utf8');
  if (
    !/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text) ||
    !/<\/svg>\s*$/i.test(text)
  )
    throw bad('This file is not a valid SVG image');
  for (const [re, what] of SVG_FORBIDDEN)
    if (re.test(text)) throw bad(`The logo must be a static SVG (no ${what})`);
  return { mime: 'image/svg+xml', base64: bytes.toString('base64') };
}

const toDto = (row: Row | undefined): z.input<typeof Branding> => {
  const b = toTemplateBranding(row);
  return {
    version: row?.version ?? null,
    ...b,
    updatedAt: row === undefined ? null : iso(row.created_at),
  };
};

export function registerBrandingRoutes(
  router: Router,
  deps: { pool: pg.Pool; logger: Logger },
): void {
  const { pool, logger } = deps;
  const manage = requirePermission('settings.manage');
  let fontCss: string | null = null;

  router.get('/settings/branding', manage, async (_req, res) => {
    sendContract(res, logger, dataEnvelope(Branding), {
      data: toDto(await currentBranding(pool)),
      requestId: requestIdOf(res),
    });
  });

  router.put('/settings/branding', manage, requireRecentAuth(60), async (req, res) => {
    const body = parseRequest(BrandingInput, 'body', req.body);
    const logo = body.logoDataUrl === null ? null : checkLogo(body.logoDataUrl);
    const row = await withTransaction(pool, async (c) => {
      // Serialize saves so version numbers stay consecutive (UNIQUE(version) also guards).
      await c.query("SELECT pg_advisory_xact_lock(hashtext('billing.branding_versions'))");
      const r = await c.query<Row>(
        `INSERT INTO billing.branding_versions (version, accent_color, footer_text, show_sac_hsn, show_tax_summary, show_bank, logo_mime, logo_base64, created_by)
         SELECT coalesce(max(version), 0) + 1, $1, $2, $3, $4, $5, $6, $7, $8 FROM billing.branding_versions
         RETURNING *`,
        [
          body.accentColor,
          body.footerText === undefined || body.footerText === '' ? null : body.footerText,
          body.showSacHsn,
          body.showTaxSummary,
          body.showBank,
          logo?.mime ?? null,
          logo?.base64 ?? null,
          principalOf(res).userId,
        ],
      );
      const saved = r.rows[0] as Row;
      await audit(c, {
        actorId: principalOf(res).userId,
        action: 'settings.branding_saved',
        entityType: 'branding',
        entityId: saved.id,
        requestId: requestIdOf(res),
        summary: { version: saved.version, accentColor: saved.accent_color, logo: logo !== null },
      });
      return saved;
    });
    sendContract(res, logger, dataEnvelope(Branding), {
      data: toDto(row),
      requestId: requestIdOf(res),
    });
  });

  router.post('/settings/branding/preview', manage, (req, res) => {
    const body = parseRequest(BrandingInput, 'body', req.body);
    if (body.logoDataUrl !== null) checkLogo(body.logoDataUrl);
    fontCss ??= bundledFontCss();
    const html = renderInvoiceHtml(sampleInvoice(), {
      fontCss,
      watermark: 'PREVIEW',
      branding: { ...body, footerText: body.footerText ?? null },
    });
    sendContract(res, logger, dataEnvelope(TemplatePreview), {
      data: { html, templateVersion: TEMPLATE_VERSION },
      requestId: requestIdOf(res),
    });
  });
}
