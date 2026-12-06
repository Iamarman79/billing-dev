import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BRANDING,
  TEMPLATE_VERSION,
  bundledFontCss,
  esc,
  renderInvoiceHtml,
  sampleInvoice,
  templateManifest,
} from '../src/index.js';
import { payload } from './fixtures.js';

/** IMP-19 template: escaped text, no remote assets, every line and exact totals (SR-07.1; AT-11/22). */
const fontCss = bundledFontCss();

describe('standard A4 template', () => {
  it('escapes user text, so nothing in a description can run or load', () => {
    const p = payload(1);
    const hostile = {
      ...p,
      lines: p.lines.map((l) => ({
        ...l,
        description: '<script>alert(1)</script><img src="https://evil.example/x.png">',
      })),
      document: { ...p.document, notes: '"quotes" & <b>tags</b>' },
    };
    const html = renderInvoiceHtml(hostile, { fontCss });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;quotes&quot; &amp; &lt;b&gt;tags&lt;/b&gt;');
    expect(esc(null)).toBe('');
  });

  it('references no remote resource and forbids loading any', () => {
    const html = renderInvoiceHtml(payload(3), { fontCss });
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("default-src 'none'");
    expect(fontCss).toContain('data:font/woff2;base64,');
  });

  it('prints all 200 lines and the snapshot totals exactly', () => {
    const p = payload(200);
    const html = renderInvoiceHtml(p, { fontCss });
    expect(html.match(/<tr>\n<td class="num">/g)).toHaveLength(200);
    expect(html).toContain('Service line 200');
    expect(html).toContain('23,600.00'); // 200 × 118.00, grouped
    expect(html).toContain('<thead>'); // header repeats on every page
  });

  it('prints the full account number only when given, and the e-invoice reference', () => {
    const bank = {
      label: 'Main',
      holder: 'Synthetic Billing Pvt Ltd',
      bankName: 'Test Bank',
      maskedAccount: 'XXXX9012',
      ifsc: 'TEST0001234',
      swift: null,
    };
    expect(renderInvoiceHtml(payload(1, { bank }), { fontCss })).toContain('Account XXXX9012');
    expect(
      renderInvoiceHtml(payload(1, { bank }), { fontCss, accountNumber: '123456789012' }),
    ).toContain('Account 123456789012');
    expect(
      renderInvoiceHtml(payload(1), {
        fontCss,
        einvoice: { irn: 'abc', acknowledgementNo: '112' },
      }),
    ).toContain('IRN abc');
  });

  it('marks previews with a watermark', () => {
    expect(renderInvoiceHtml(payload(1), { fontCss, watermark: 'DRAFT' })).toContain(
      'class="watermark">DRAFT<',
    );
  });

  it('applies branding: accent colour, logo, footer and optional sections', () => {
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    const html = renderInvoiceHtml(sampleInvoice(), {
      fontCss,
      branding: {
        accentColor: '#0f766e',
        logoDataUrl: logo,
        footerText: 'Thanks! <b>x</b>',
        showSacHsn: false,
        showTaxSummary: false,
        showBank: false,
      },
    });
    expect(html).toContain('--accent: #0f766e');
    expect(html).toContain(`<img src="${logo}" alt="Company logo">`);
    expect(html).toContain('Thanks! &lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('SAC/HSN 998391');
    expect(html).not.toContain('Tax summary');
    expect(html).not.toContain('Payment details');
    const defaults = renderInvoiceHtml(sampleInvoice(), { fontCss, branding: DEFAULT_BRANDING });
    expect(defaults).toContain('SAC/HSN 998391');
    expect(defaults).toContain('Payment details');
  });

  it('never lets an unsafe logo or colour into the page', () => {
    const html = renderInvoiceHtml(sampleInvoice(), {
      fontCss,
      branding: {
        ...DEFAULT_BRANDING,
        accentColor: 'red;} body{display:none',
        logoDataUrl: 'https://evil.example/logo.png',
      },
    });
    expect(html).toContain(`--accent: ${DEFAULT_BRANDING.accentColor}`);
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('<img');
    expect(
      renderInvoiceHtml(sampleInvoice(), {
        fontCss,
        branding: { ...DEFAULT_BRANDING, logoDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
      }),
    ).not.toContain('<img');
  });

  it('records its exact content; any change needs a new TEMPLATE_VERSION', () => {
    const m = templateManifest();
    expect(m.key).toBe('standard-a4');
    expect(m.assets).toHaveLength(4);
    // If this fails you changed the template: bump TEMPLATE_VERSION and update the hash.
    expect({ version: TEMPLATE_VERSION, hash: m.contentHash }).toEqual({
      version: 2,
      hash: EXPECTED_HASH,
    });
  });
});

const EXPECTED_HASH = '3ce96326dd0f1ad18be862ad9136e8c12d77b55874ee42d05e0dae7f0f03e394';
