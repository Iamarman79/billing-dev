import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

/**
 * Standard A4 invoice template (IMP-19; SRS-005 §09 SR-07.1). Rendered ONLY from the frozen
 * snapshot payload (never live master data), with every user-supplied string escaped and
 * fonts embedded as data URLs, so the page needs no network access at all. Branding is
 * provisional until the company approves it.
 *
 * Any change to the markup, styles or fonts must bump TEMPLATE_VERSION: issued PDFs record
 * the exact template version they were rendered with (BSD-006 §06 template_versions).
 */
export const TEMPLATE_KEY = 'standard-a4';
export const TEMPLATE_VERSION = 2; // v2: customizable branding (accent, logo, footer, sections)

/** The snapshot payload fields this template prints (schemaVersion 1, IMP-17). */
export interface SnapshotPayload {
  readonly schemaVersion: number;
  readonly document: {
    readonly number: string;
    readonly type: string | null;
    readonly supplyType: string | null;
    readonly issueDate: string | null;
    readonly dueDate: string | null;
    readonly placeOfSupply: string | null;
    readonly reverseCharge: boolean;
    readonly currency: string;
    readonly reference: string | null;
    readonly notes: string | null;
    readonly declaration: string | null;
  };
  readonly supplier: {
    readonly legalName: string | null;
    readonly displayName: string | null;
    readonly address: Readonly<Record<string, unknown>> | null;
    readonly email: string | null;
    readonly phone: string | null;
    readonly website: string | null;
    readonly gstin: string | null;
    readonly stateCode: string | null;
  };
  readonly recipient: {
    readonly name: string | null;
    readonly legalName: string | null;
    readonly country: string | null;
    readonly taxId: string | null;
    readonly billingAddress: Readonly<Record<string, unknown>> | null;
    readonly contact: { readonly name: string; readonly email: string | null } | null;
  };
  readonly lines: readonly {
    readonly position: number;
    readonly description: string;
    readonly sacHsn: string | null;
    readonly unit: string | null;
    readonly quantity: string | null;
    readonly unitPrice: string | null;
    readonly lineDiscount: string | null;
    readonly allocatedDiscount: string | null;
    readonly taxable: string | null;
    readonly taxTotal: string | null;
    readonly lineTotal: string | null;
    readonly taxes: readonly {
      readonly code: string;
      readonly rate: string;
      readonly amount: string;
    }[];
  }[];
  readonly totals: {
    readonly gross: string;
    readonly lineDiscount: string;
    readonly documentDiscount: string;
    readonly taxable: string;
    readonly taxTotal: string;
    readonly rounding: string;
    readonly total: string;
  };
  readonly taxBreakdown: readonly {
    readonly code: string;
    readonly rate: string;
    readonly amount: string;
  }[];
  readonly bank: {
    readonly label: string;
    readonly holder: string;
    readonly bankName: string;
    readonly maskedAccount: string;
    readonly ifsc: string | null;
    readonly swift: string | null;
  } | null;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** HTML-escapes untrusted text (SRS §09: "escaped user text ... untrusted HTML blocked"). */
export function esc(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** Exact formatting of a decimal string (no float conversion). */
function money(amount: string | null, currency: string): string {
  if (amount === null) return '';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      currencyDisplay: 'code',
      minimumFractionDigits: amount.includes('.') ? (amount.split('.')[1]?.length ?? 0) : 0,
      maximumFractionDigits: 6,
    }).format(amount as Intl.StringNumericLiteral);
  } catch {
    return `${currency} ${amount}`;
  }
}
const plain = (amount: string | null) => (amount === null ? '' : amount);

function address(a: Readonly<Record<string, unknown>> | null): string {
  if (a === null) return '';
  return ['line1', 'line2', 'city', 'stateCode', 'postcode', 'country']
    .map((k) => a[k])
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .map((v) => esc(v))
    .join(', ');
}

const DOC_TITLES: Record<string, string> = {
  TAX_INVOICE: 'Tax Invoice',
  BILL_OF_SUPPLY: 'Bill of Supply',
  EXPORT_INVOICE: 'Invoice (Export)',
  INVOICE: 'Invoice',
};

const FONT_FILES = [
  ['latin', 400],
  ['latin', 700],
  ['latin-ext', 400],
  ['latin-ext', 700],
] as const;
const require = createRequire(import.meta.url);

/** The bundled font files (Noto Sans, OFL-1.1). */
function fontFiles(): { name: string; weight: number; bytes: Buffer }[] {
  return FONT_FILES.map(([subset, weight]) => {
    const name = `noto-sans-${subset}-${String(weight)}-normal.woff2`;
    return {
      name,
      weight,
      bytes: readFileSync(require.resolve(`@fontsource/noto-sans/files/${name}`)),
    };
  });
}

/** @font-face rules with embedded data URLs (no network). */
export function bundledFontCss(): string {
  return fontFiles()
    .map(
      (f) =>
        `@font-face{font-family:'Invoice Sans';font-style:normal;font-weight:${String(f.weight)};font-display:block;` +
        `src:url(data:font/woff2;base64,${f.bytes.toString('base64')}) format('woff2');}`,
    )
    .join('\n');
}

const CSS = `
@page { size: A4; margin: 14mm 12mm 18mm 12mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: 'Invoice Sans', sans-serif; font-size: 9pt; color: #111; line-height: 1.35; }
h1 { font-size: 16pt; margin: 0 0 2mm; }
.muted { color: #555; }
.parties { display: flex; gap: 8mm; margin: 4mm 0; }
.parties > div { flex: 1; }
.label { font-size: 7.5pt; text-transform: uppercase; letter-spacing: .04em; color: #555; margin-bottom: 1mm; }
.meta { width: 100%; border-collapse: collapse; margin: 2mm 0 4mm; }
.meta td { padding: .6mm 2mm .6mm 0; vertical-align: top; }
table.lines { width: 100%; border-collapse: collapse; }
table.lines thead { display: table-header-group; }
table.lines th { text-align: left; font-weight: 700; border-bottom: .4mm solid #111; padding: 1.5mm 1mm; font-size: 8pt; }
table.lines td { border-bottom: .2mm solid #ccc; padding: 1.2mm 1mm; vertical-align: top; }
table.lines tr { break-inside: avoid; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.desc { word-break: break-word; }
.summary { display: flex; justify-content: space-between; gap: 8mm; margin-top: 4mm; break-inside: avoid; }
.totals { border-collapse: collapse; min-width: 70mm; }
.totals td { padding: .8mm 1mm; }
.totals tr.grand td { border-top: .4mm solid #111; font-weight: 700; font-size: 11pt; }
.block { margin-top: 4mm; break-inside: avoid; }
.watermark { position: fixed; top: 40%; left: 0; right: 0; text-align: center; font-size: 60pt; color: rgba(200,0,0,.12); transform: rotate(-30deg); }
`;

/** Fixed input used to fingerprint the markup (covers every optional section). */
const REFERENCE_PAYLOAD: SnapshotPayload = {
  schemaVersion: 1,
  document: {
    number: 'REF/0001',
    type: 'TAX_INVOICE',
    supplyType: 'INTRA_STATE',
    issueDate: '2000-01-01',
    dueDate: '2000-01-02',
    placeOfSupply: '27',
    reverseCharge: true,
    currency: 'INR',
    reference: 'REF',
    notes: 'REF',
    declaration: 'REF',
  },
  supplier: {
    legalName: 'REF',
    displayName: 'REF',
    address: { line1: 'REF', city: 'REF', country: 'IN' },
    email: 'REF',
    phone: 'REF',
    website: 'REF',
    gstin: 'REF',
    stateCode: '27',
  },
  recipient: {
    name: 'REF',
    legalName: 'REF',
    country: 'IN',
    taxId: 'REF',
    billingAddress: { line1: 'REF', city: 'REF', country: 'IN' },
    contact: { name: 'REF', email: 'REF' },
  },
  lines: [
    {
      position: 1,
      description: 'REF',
      sacHsn: '0000',
      unit: 'UNIT',
      quantity: '1',
      unitPrice: '1',
      lineDiscount: '0.10',
      allocatedDiscount: '0.10',
      taxable: '0.80',
      taxTotal: '0.14',
      lineTotal: '0.94',
      taxes: [{ code: 'IGST', rate: '18', amount: '0.14' }],
    },
  ],
  totals: {
    gross: '1.00',
    lineDiscount: '0.10',
    documentDiscount: '0.10',
    taxable: '0.80',
    taxTotal: '0.14',
    rounding: '0.01',
    total: '0.95',
  },
  taxBreakdown: [{ code: 'IGST', rate: '18', amount: '0.14' }],
  bank: {
    label: 'REF',
    holder: 'REF',
    bankName: 'REF',
    maskedAccount: 'XXXX0000',
    ifsc: 'REF',
    swift: 'REF',
  },
};

/** Content identity of this template version (markup source, styles and font files). */
export function templateManifest(): {
  key: string;
  version: number;
  contentHash: string;
  assets: { name: string; sha256: string }[];
} {
  const assets = fontFiles().map((f) => ({
    name: f.name,
    sha256: createHash('sha256').update(f.bytes).digest('hex'),
  }));
  const contentHash = createHash('sha256')
    .update(TEMPLATE_KEY)
    .update(String(TEMPLATE_VERSION))
    .update(CSS)
    // The markup's output for a fixed reference invoice: identical in source and build.
    .update(
      renderInvoiceHtml(REFERENCE_PAYLOAD, {
        fontCss: '',
        accountNumber: '000000000000',
        watermark: 'REF',
        einvoice: { irn: 'REF', acknowledgementNo: 'REF' },
      }),
    )
    .update(JSON.stringify(assets))
    .digest('hex');
  return { key: TEMPLATE_KEY, version: TEMPLATE_VERSION, contentHash, assets };
}

/** Company branding chosen in Settings (versioned; frozen per issued invoice). */
export interface Branding {
  /** #rrggbb */
  readonly accentColor: string;
  /** data:image/png|jpeg;base64,… (never a URL) */
  readonly logoDataUrl: string | null;
  readonly footerText: string | null;
  readonly showSacHsn: boolean;
  readonly showTaxSummary: boolean;
  readonly showBank: boolean;
}

export const DEFAULT_BRANDING: Branding = {
  accentColor: '#1d4ed8',
  logoDataUrl: null,
  footerText: null,
  showSacHsn: true,
  showTaxSummary: true,
  showBank: true,
};

const SAFE_COLOR = /^#[0-9a-f]{6}$/;
const SAFE_LOGO = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

export interface RenderOptions {
  /** Output of bundledFontCss(), injected once per render. */
  readonly fontCss: string;
  /** Full account number (decrypted by the renderer) or null to print the masked form. */
  readonly accountNumber?: string | null;
  /** E.g. "DRAFT" for previews (SR-07.1). Issued PDFs have none. */
  readonly watermark?: string;
  /** IRN and acknowledgement for e-invoices. */
  readonly einvoice?: { readonly irn: string; readonly acknowledgementNo: string } | null;
  /** Company branding; defaults apply when absent. */
  readonly branding?: Branding;
}

export function renderInvoiceHtml(p: SnapshotPayload, options: RenderOptions): string {
  const brand = options.branding ?? DEFAULT_BRANDING;
  const cur = p.document.currency;
  const d = p.document;
  const title = DOC_TITLES[d.type ?? ''] ?? 'Invoice';
  const rows = p.lines
    .map(
      (l) => `<tr>
<td class="num">${esc(l.position)}</td>
<td class="desc">${esc(l.description)}${l.sacHsn === null || !brand.showSacHsn ? '' : `<div class="muted">SAC/HSN ${esc(l.sacHsn)}</div>`}</td>
<td class="num">${esc(plain(l.quantity))}${l.unit === null ? '' : ` <span class="muted">${esc(l.unit.toLowerCase())}</span>`}</td>
<td class="num">${esc(plain(l.unitPrice))}</td>
<td class="num">${esc(plain(l.taxable))}</td>
<td class="num">${l.taxes.map((t) => `${esc(t.code)} ${esc(t.rate)}%: ${esc(t.amount)}`).join('<br>')}</td>
<td class="num">${esc(plain(l.lineTotal))}</td>
</tr>`,
    )
    .join('\n');
  const t = p.totals;
  const totalRow = (label: string, value: string, show = true) =>
    show ? `<tr><td>${esc(label)}</td><td class="num">${esc(money(value, cur))}</td></tr>` : '';
  const zero = (v: string) => /^0(\.0+)?$/.test(v);
  // Defence in depth: only a hex colour and an inline PNG/JPEG ever reach the page.
  const accent = SAFE_COLOR.test(brand.accentColor)
    ? brand.accentColor
    : DEFAULT_BRANDING.accentColor;
  const logo =
    brand.logoDataUrl !== null && SAFE_LOGO.test(brand.logoDataUrl) ? brand.logoDataUrl : null;
  const bank = brand.showBank ? p.bank : null;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(d.number)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>${options.fontCss}
${CSS}
:root { --accent: ${accent}; }
h1 { color: var(--accent); }
table.lines th { border-bottom-color: var(--accent); }
.totals tr.grand td { border-top-color: var(--accent); }
.brand { display: flex; justify-content: space-between; align-items: flex-start; gap: 6mm; }
.brand img { max-height: 18mm; max-width: 60mm; object-fit: contain; }
.footer-text { margin-top: 6mm; padding-top: 2mm; border-top: .2mm solid #ccc; color: #555; font-size: 8pt; }</style></head>
<body>
${options.watermark === undefined ? '' : `<div class="watermark">${esc(options.watermark)}</div>`}
<header>
<div class="brand"><h1>${esc(title)}</h1>${logo === null ? '' : `<img src="${logo}" alt="Company logo">`}</div>
<table class="meta"><tr>
<td><div class="label">Invoice number</div><strong>${esc(d.number)}</strong></td>
<td><div class="label">Invoice date</div>${esc(d.issueDate)}</td>
<td><div class="label">Due date</div>${esc(d.dueDate)}</td>
<td><div class="label">Place of supply</div>${esc(d.placeOfSupply === 'OUTSIDE_INDIA' ? 'Outside India' : d.placeOfSupply)}</td>
</tr></table>
${d.reverseCharge ? '<p><strong>Tax payable on reverse charge: Yes</strong></p>' : ''}
${options.einvoice === undefined || options.einvoice === null ? '' : `<p class="muted">IRN ${esc(options.einvoice.irn)} · Ack. no. ${esc(options.einvoice.acknowledgementNo)}</p>`}
</header>
<section class="parties">
<div><div class="label">From</div><strong>${esc(p.supplier.legalName)}</strong>
${p.supplier.displayName === null ? '' : `<div>${esc(p.supplier.displayName)}</div>`}
<div>${address(p.supplier.address)}</div>
${p.supplier.gstin === null ? '' : `<div>GSTIN ${esc(p.supplier.gstin)}</div>`}
<div class="muted">${[p.supplier.email, p.supplier.phone, p.supplier.website]
    .filter((v) => v !== null)
    .map(esc)
    .join(' · ')}</div></div>
<div><div class="label">Bill to</div><strong>${esc(p.recipient.legalName ?? p.recipient.name)}</strong>
<div>${address(p.recipient.billingAddress)}</div>
${p.recipient.taxId === null ? '' : `<div>Tax ID ${esc(p.recipient.taxId)}</div>`}
${p.recipient.contact === null ? '' : `<div class="muted">Attn: ${esc(p.recipient.contact.name)}${p.recipient.contact.email === null ? '' : ` · ${esc(p.recipient.contact.email)}`}</div>`}</div>
</section>
${d.reference === null ? '' : `<p><span class="label">Reference</span> ${esc(d.reference)}</p>`}
<table class="lines">
<thead><tr><th class="num">#</th><th>Description</th><th class="num">Qty</th><th class="num">Rate (${esc(cur)})</th><th class="num">Taxable</th><th class="num">Tax</th><th class="num">Amount</th></tr></thead>
<tbody>
${rows}
</tbody></table>
<section class="summary">
<div>${p.taxBreakdown.length === 0 || !brand.showTaxSummary ? '' : `<div class="label">Tax summary</div>${p.taxBreakdown.map((b) => `<div>${esc(b.code)} @ ${esc(b.rate)}%: ${esc(money(b.amount, cur))}</div>`).join('')}`}</div>
<table class="totals">
${totalRow('Subtotal', t.gross)}
${totalRow('Discounts', t.lineDiscount, !zero(t.lineDiscount))}
${totalRow('Invoice discount', t.documentDiscount, !zero(t.documentDiscount))}
${totalRow('Taxable value', t.taxable)}
${totalRow('Tax', t.taxTotal)}
${totalRow('Rounding', t.rounding, !zero(t.rounding))}
<tr class="grand"><td>Total</td><td class="num">${esc(money(t.total, cur))}</td></tr>
</table>
</section>
${
  bank === null
    ? ''
    : `<section class="block"><div class="label">Payment details</div>
<div>${esc(bank.holder)} · ${esc(bank.bankName)}</div>
<div>Account ${esc(options.accountNumber ?? bank.maskedAccount)}${bank.ifsc === null ? '' : ` · IFSC ${esc(bank.ifsc)}`}${bank.swift === null ? '' : ` · SWIFT ${esc(bank.swift)}`}</div></section>`
}
${d.declaration === null ? '' : `<section class="block"><div class="label">Declaration</div><div>${esc(d.declaration)}</div></section>`}
${d.notes === null ? '' : `<section class="block"><div class="label">Notes</div><div>${esc(d.notes)}</div></section>`}
${brand.footerText === null || brand.footerText === '' ? '' : `<div class="footer-text">${esc(brand.footerText)}</div>`}
</body></html>`;
}

/** A realistic synthetic invoice for previews in Settings (never real data). */
export function sampleInvoice(): SnapshotPayload {
  return {
    ...REFERENCE_PAYLOAD,
    document: {
      ...REFERENCE_PAYLOAD.document,
      number: 'INV/26-27/0001',
      issueDate: '2026-12-03',
      dueDate: '2026-12-18',
      reverseCharge: false,
      reference: 'PO-4471',
      notes: 'Thank you for your business.',
      declaration: null,
    },
    supplier: {
      ...REFERENCE_PAYLOAD.supplier,
      legalName: 'Your Company Pvt Ltd',
      displayName: null,
      gstin: '27AAPFU0939F1ZV',
      email: 'accounts@example.test',
      phone: null,
      website: null,
      address: { line1: '1 Example Road', city: 'Pune', stateCode: '27', country: 'IN' },
    },
    recipient: {
      name: 'Sample Client Pvt Ltd',
      legalName: null,
      country: 'IN',
      taxId: null,
      billingAddress: { line1: '2 Sample Lane', city: 'Mumbai', stateCode: '27', country: 'IN' },
      contact: { name: 'Priya', email: 'priya@example.test' },
    },
    lines: [1, 2, 3].map((i) => ({
      position: i,
      description:
        ['Brand identity design', 'Website design (5 pages)', 'Social media kit'][i - 1] ?? '',
      sacHsn: '998391',
      unit: 'SERVICE',
      quantity: '1',
      unitPrice: '10000',
      lineDiscount: '0.00',
      allocatedDiscount: '0.00',
      taxable: '10000.00',
      taxTotal: '1800.00',
      lineTotal: '11800.00',
      taxes: [
        { code: 'CGST', rate: '9', amount: '900.00' },
        { code: 'SGST', rate: '9', amount: '900.00' },
      ],
    })),
    totals: {
      gross: '30000.00',
      lineDiscount: '0.00',
      documentDiscount: '0.00',
      taxable: '30000.00',
      taxTotal: '5400.00',
      rounding: '0.00',
      total: '35400.00',
    },
    taxBreakdown: [
      { code: 'CGST', rate: '9', amount: '2700.00' },
      { code: 'SGST', rate: '9', amount: '2700.00' },
    ],
    bank: {
      label: 'Main',
      holder: 'Your Company Pvt Ltd',
      bankName: 'Example Bank',
      maskedAccount: 'XXXX1234',
      ifsc: 'EXMP0001234',
      swift: null,
    },
  };
}
