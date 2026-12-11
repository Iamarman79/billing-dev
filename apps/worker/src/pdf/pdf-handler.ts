import {
  DEFAULT_BRANDING,
  type SnapshotPayload,
  TEMPLATE_KEY,
  TEMPLATE_VERSION,
  bundledFontCss,
  renderCustomTemplate,
  renderInvoiceHtml,
  templateManifest,
} from '@billing/invoice-templates';
import { type FieldCipher, type ObjectStore } from '@billing/shared/server';
import type pg from 'pg';
import { permanent, retryable } from '../jobs/errors.js';
import type { JobHandler } from '../jobs/processor.js';
import type { PdfRenderer } from './renderer.js';

export const RENDERER_VERSION = 'playwright-core-1.65.1/chromium';

/**
 * `invoice.pdf` (IMP-19; SRS-005 §09 SR-07.1–3): renders an ISSUED invoice's frozen
 * snapshot to A4 PDF, stores it privately (write-once, SHA-256) and marks the document
 * READY with its template version. Never changes the invoice lifecycle; a failure leaves
 * issuance intact and retries reuse the same snapshot and number. Idempotent: a READY
 * document is left alone, and a file already stored for this generation is adopted.
 */
export function pdfHandler(deps: {
  store: ObjectStore | null;
  renderer: PdfRenderer;
  cipher: FieldCipher | null;
}): JobHandler {
  let fontCss: string | null = null;
  return async (job, { pool }) => {
    const invoiceId = typeof job.payload.invoiceId === 'string' ? job.payload.invoiceId : '';
    const generation = typeof job.payload.generation === 'number' ? job.payload.generation : 1;
    const doc = (
      await pool.query<{ id: string; status: string }>(
        `SELECT id, status FROM billing.documents WHERE invoice_id = $1 AND kind = 'INVOICE_PDF' AND generation = $2`,
        [invoiceId, generation],
      )
    ).rows[0];
    if (doc === undefined) throw permanent('NOT_FOUND', 'No document row for this PDF');
    if (doc.status === 'READY') return;
    try {
      const store = deps.store;
      if (store === null)
        throw permanent('STORAGE_NOT_CONFIGURED', 'No private document storage is configured');

      const src = (
        await pool.query<{
          state: string;
          payload: SnapshotPayload & { bank: { accountCiphertext?: string } | null };
          irn: string | null;
          ack: string | null;
        }>(
          `SELECT i.state, s.payload, r.irn, r.acknowledgement_no AS ack
             FROM billing.invoices i JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
             LEFT JOIN billing.invoice_registrations r ON r.invoice_id = i.id AND r.status = 'REGISTERED'
            WHERE i.id = $1`,
          [invoiceId],
        )
      ).rows[0];
      if (src === undefined) throw permanent('NO_SNAPSHOT', 'The invoice has no frozen snapshot');
      // No document is produced while statutory registration is pending.
      if (src.state !== 'ISSUED' && src.state !== 'CANCELLED')
        throw permanent('NOT_ISSUED', `Invoice is ${src.state}`);

      await pool.query(
        `UPDATE billing.documents SET status = 'PROCESSING', error_code = NULL WHERE id = $1 AND status <> 'READY'`,
        [doc.id],
      );
      // An uploaded template frozen into this invoice at issue (none → built-in).
      const customId = (src.payload as { customTemplateId?: unknown }).customTemplateId;
      const custom =
        typeof customId === 'string'
          ? (
              await pool.query<{
                id: string;
                version: number;
                format: 'HTML' | 'SVG';
                source: string;
                content_hash: string;
                uploaded_by: string;
              }>('SELECT * FROM billing.custom_templates WHERE id = $1', [customId])
            ).rows[0]
          : undefined;
      if (typeof customId === 'string' && custom === undefined)
        throw permanent('NO_TEMPLATE', 'The invoice template it was issued with is missing');
      const templateId =
        custom === undefined ? await registerTemplate(pool) : await registerCustom(pool, custom);
      const account =
        deps.cipher !== null && typeof src.payload.bank?.accountCiphertext === 'string'
          ? deps.cipher.decrypt(src.payload.bank.accountCiphertext)
          : null;
      // The branding version frozen into this invoice at issue (none → defaults).
      const brandingId = (src.payload as { brandingVersionId?: unknown }).brandingVersionId;
      const row =
        typeof brandingId === 'string'
          ? (
              await pool.query<{
                accent_color: string;
                footer_text: string | null;
                show_sac_hsn: boolean;
                show_tax_summary: boolean;
                show_bank: boolean;
                logo_mime: string | null;
                logo_base64: string | null;
              }>('SELECT * FROM billing.branding_versions WHERE id = $1', [brandingId])
            ).rows[0]
          : undefined;
      const branding =
        row === undefined
          ? DEFAULT_BRANDING
          : {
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
      fontCss ??= bundledFontCss();
      const einvoice =
        src.irn === null || src.ack === null ? null : { irn: src.irn, acknowledgementNo: src.ack };
      let html: string;
      if (custom !== undefined) {
        try {
          html = renderCustomTemplate(custom.format, custom.source, src.payload, {
            fontCss,
            accountNumber: account,
            logoDataUrl: branding.logoDataUrl,
            einvoice,
          });
        } catch (e) {
          throw permanent('TEMPLATE_INVALID', (e as Error).message);
        }
      } else
        html = renderInvoiceHtml(src.payload, {
          fontCss,
          accountNumber: account,
          einvoice,
          branding,
        });
      const result = await deps.renderer.render(html, src.payload.document.number);
      if (result.blockedRequests > 0)
        throw permanent('REMOTE_ASSET', 'The template tried to load a remote resource');
      if (result.pages < 1) throw retryable('EMPTY_PDF', 'The renderer produced no pages');
      const key = `invoices/${invoiceId}/invoice-${String(generation)}.pdf`;
      const stored = await store.putOnce(key, result.pdf);
      await pool.query(
        `UPDATE billing.documents
            SET status = 'READY', object_key = $2, sha256 = $3, mime = 'application/pdf', size_bytes = $4,
                ready_at = now(), template_version_id = $5, scan_status = 'NOT_REQUIRED', error_code = NULL
          WHERE id = $1 AND status <> 'READY'`,
        [doc.id, stored.key, stored.sha256, stored.size, templateId],
      );
    } catch (error) {
      const last = job.attempt >= job.maxAttempts;
      const raw = (error as { code?: unknown }).code;
      const code = typeof raw === 'string' ? raw : 'RENDER_FAILED';
      await pool.query(
        `UPDATE billing.documents SET status = $2::varchar, error_code = $3 WHERE id = $1 AND status <> 'READY'`,
        [
          doc.id,
          last || (error as { kind?: string }).kind === 'permanent' ? 'FAILED' : 'QUEUED',
          code.slice(0, 100),
        ],
      );
      throw error;
    }
  };
}

/** Records an uploaded template as the template version that rendered a PDF. */
async function registerCustom(
  pool: pg.Pool,
  t: { version: number; content_hash: string; uploaded_by: string },
): Promise<string> {
  const key = `custom-${String(t.version)}`;
  await pool.query(
    `INSERT INTO billing.template_versions (template_key, version, asset_manifest, content_hash, renderer_version, published_by)
     VALUES ($1, 1, '[]', $2, 'custom-template-1', $3) ON CONFLICT (template_key, version) DO NOTHING`,
    [key, t.content_hash, t.uploaded_by],
  );
  const row = (
    await pool.query<{ id: string; content_hash: string }>(
      'SELECT id, content_hash FROM billing.template_versions WHERE template_key = $1 AND version = 1',
      [key],
    )
  ).rows[0];
  if (row === undefined || row.content_hash !== t.content_hash)
    throw permanent('TEMPLATE_MISMATCH', 'Uploaded template does not match its registered version');
  return row.id;
}

/** Registers (once) the template version this worker ships; refuses a changed template. */
async function registerTemplate(pool: pg.Pool): Promise<string> {
  const m = templateManifest();
  await pool.query(
    `INSERT INTO billing.template_versions (template_key, version, asset_manifest, content_hash, renderer_version)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (template_key, version) DO NOTHING`,
    [TEMPLATE_KEY, TEMPLATE_VERSION, JSON.stringify(m.assets), m.contentHash, RENDERER_VERSION],
  );
  const row = (
    await pool.query<{ id: string; content_hash: string }>(
      'SELECT id, content_hash FROM billing.template_versions WHERE template_key = $1 AND version = $2',
      [TEMPLATE_KEY, TEMPLATE_VERSION],
    )
  ).rows[0];
  if (row === undefined) throw retryable('TEMPLATE', 'Template version not registered');
  if (row.content_hash !== m.contentHash)
    throw permanent(
      'TEMPLATE_CHANGED',
      `Template ${TEMPLATE_KEY} v${String(TEMPLATE_VERSION)} changed without a new version`,
    );
  return row.id;
}
