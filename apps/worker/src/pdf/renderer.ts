import { esc } from '@billing/invoice-templates';
import { type Browser, chromium } from 'playwright-core';

/**
 * Isolated headless Chromium PDF renderer (IMP-19; SRS-005 §09 "Render isolated Chromium
 * with trusted bundled fonts/assets ... block arbitrary remote requests"). Uses
 * playwright-core (already pinned for browser tests) rather than adding Puppeteer: same
 * Chromium engine, no new dependency or install script. Decision recorded for review.
 *
 * Every network request from the page is aborted; the HTML must be self-contained
 * (fonts are data URLs). JavaScript is disabled in the page.
 */
export interface RenderResult {
  readonly pdf: Buffer;
  readonly pages: number;
  /** Requests the page attempted (all blocked). Expected 0 for trusted templates. */
  readonly blockedRequests: number;
}

export function createPdfRenderer(options: { executablePath?: string } = {}) {
  let browser: Promise<Browser> | null = null;
  const launch = () => {
    browser ??= chromium.launch({
      headless: true,
      ...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
      args: ['--disable-gpu', '--no-first-run', '--disable-extensions'],
    });
    return browser;
  };

  return {
    async render(html: string, footerLabel: string): Promise<RenderResult> {
      const b = await launch();
      const context = await b.newContext({ javaScriptEnabled: false, offline: true });
      let blocked = 0;
      try {
        await context.route('**/*', async (route) => {
          blocked += 1;
          await route.abort('blockedbyclient');
        });
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: 'load' });
        const pdf = await page.pdf({
          format: 'A4',
          printBackground: true,
          preferCSSPageSize: true,
          displayHeaderFooter: true,
          headerTemplate: '<div></div>',
          footerTemplate: `<div style="font-size:7px;width:100%;text-align:center;color:#555">${esc(footerLabel)} · Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
        });
        return { pdf, pages: countPages(pdf), blockedRequests: blocked };
      } finally {
        await context.close();
      }
    },
    async close(): Promise<void> {
      if (browser !== null) await (await browser).close();
      browser = null;
    },
  };
}

/** Number of page objects in a PDF (Chromium writes `/Type /Page` per page). */
export function countPages(pdf: Buffer): number {
  return pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
}

export type PdfRenderer = ReturnType<typeof createPdfRenderer>;
