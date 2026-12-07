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
    expect(html.match(/<tr>\n<td class="desc">/g)).toHaveLength(200);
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
    expect(renderInvoiceHtml(payload(1, { bank }), { fontCss })).toContain('<td>XXXX9012</td>');
    expect(
      renderInvoiceHtml(payload(1, { bank }), { fontCss, accountNumber: '123456789012' }),
    ).toContain('<td>123456789012</td>');
    expect(
      renderInvoiceHtml(payload(1), {
        fontCss,
        einvoice: { irn: 'abc', acknowledgementNo: '112' },
      }),
    ).toContain('IRN abc');
  });

  it('prints foreign VAT as "VAT" and hides tax columns when nothing is taxed', () => {
    const p = payload(1);
    const vat = {
      ...p,
      document: { ...p.document, currency: 'GBP' },
      lines: p.lines.map((l) => ({
        ...l,
        taxes: [{ code: 'FOREIGN_VAT', rate: '20', amount: '20.00' }],
      })),
      taxBreakdown: [{ code: 'FOREIGN_VAT', rate: '20', amount: '20.00' }],
    };
    const html = renderInvoiceHtml(vat, { fontCss });
    expect(html).toContain('VAT @ 20%');
    expect(html).not.toContain('FOREIGN_VAT');
    const none = renderInvoiceHtml(
      {
        ...p,
        lines: p.lines.map((l) => ({ ...l, taxes: [], taxTotal: '0.00' })),
        totals: { ...p.totals, taxTotal: '0.00' },
        taxBreakdown: [],
      },
      { fontCss },
    );
    expect(none).not.toContain('<th class="num">Tax</th>');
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
    expect(html).not.toContain('CGST @ 9%');
    expect(html).not.toContain('Payment details');
    const defaults = renderInvoiceHtml(sampleInvoice(), { fontCss, branding: DEFAULT_BRANDING });
    expect(defaults).toContain('SAC/HSN 998391');
    expect(defaults).toContain('Payment details');
    expect(defaults).toContain('CGST @ 9%');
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
        branding: { ...DEFAULT_BRANDING, logoDataUrl: 'data:image/svg+xml,<svg onload=x>' },
      }),
    ).not.toContain('<img');
    const svg = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
    expect(
      renderInvoiceHtml(sampleInvoice(), {
        fontCss,
        branding: { ...DEFAULT_BRANDING, logoDataUrl: svg },
      }),
    ).toContain(`<img src="${svg}" alt="Company logo">`);
  });

  it('records its exact content; any change needs a new TEMPLATE_VERSION', () => {
    const m = templateManifest();
    expect(m.key).toBe('standard-a4');
    expect(m.assets).toHaveLength(4);
    // If this fails you changed the template: bump TEMPLATE_VERSION and update the hash.
    expect({ version: TEMPLATE_VERSION, hash: m.contentHash }).toEqual({
      version: 3,
      hash: EXPECTED_HASH,
    });
  });
});

const EXPECTED_HASH = 'dcd525eeb0e10d0c3a9581a86773b3c6578294fc8ea6f6d344e757083b065e02';
