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
export const TEMPLATE_VERSION = 3; // v3: card layout matching the company's existing invoice design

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
export function money(amount: string | null, currency: string): string {
  if (amount === null) return '';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: amount.includes('.') ? (amount.split('.')[1]?.length ?? 0) : 0,
      maximumFractionDigits: 6,
    }).format(amount as Intl.StringNumericLiteral);
  } catch {
    return `${currency} ${amount}`;
  }
}
const plain = (amount: string | null) => (amount === null ? '' : amount);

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
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: 'Invoice Sans', sans-serif; font-size: 9pt; color: #1f2937; line-height: 1.4; background: #f8fafc; }
.top { background: #f1f4f8; padding: 9mm 12mm 7mm; display: flex; justify-content: space-between; align-items: center; }

.top img { max-height: 16mm; max-width: 60mm; object-fit: contain; }
.wordmark { font-size: 17pt; font-weight: 700; color: #111827; }
.wordmark span { color: var(--accent); }
.page { padding: 7mm 12mm 6mm; }
.titlebar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 5mm; }
h1 { font-size: 22pt; margin: 0; color: #111827; }
.pill { background: var(--accent); color: #fff; font-weight: 700; border-radius: 5mm; padding: 1.6mm 5mm; font-size: 10pt; }
.bar { display: flex; justify-content: space-between; background: #eef1f5; border-radius: 6mm; padding: 3mm 6mm; font-weight: 700; font-size: 10pt; margin-bottom: 4mm; }
.cards { display: flex; gap: 4mm; margin-bottom: 4mm; }
.card { flex: 1; background: #eef1f5; border-radius: 4mm; padding: 4mm 6mm; break-inside: avoid; }
.label { font-size: 8pt; color: #6b7280; margin-bottom: 1mm; }
.name { font-size: 11pt; font-weight: 700; color: #111827; margin-bottom: .5mm; }
.project { background: #eaf3fe; border: .2mm solid #d6e6fb; border-radius: 4mm; padding: 4mm 6mm; margin-bottom: 4mm; break-inside: avoid; }
.project .label { text-transform: uppercase; letter-spacing: .04em; }
.project .title { font-size: 13pt; font-weight: 700; color: #111827; }
.muted { color: #6b7280; }
.small { font-size: 8pt; }
.linebox { border: .2mm solid #e5e7eb; border-radius: 4mm; overflow: hidden; background: #fff; }
table.lines { width: 100%; border-collapse: collapse; }
table.lines thead { display: table-header-group; }
table.lines th { text-align: left; font-weight: 700; background: #eef1f5; padding: 3mm 4mm; font-size: 9pt; }
table.lines th.num { text-align: right; }
table.lines th.c { text-align: center; }
table.lines td { padding: 3mm 4mm; vertical-align: top; }
table.lines tr { break-inside: avoid; }
.item { font-weight: 700; color: #111827; }
.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.c { text-align: center; }
.desc { word-break: break-word; }
.summary { display: flex; justify-content: flex-end; margin-top: 5mm; break-inside: avoid; }
.totals { border-collapse: collapse; min-width: 85mm; font-size: 10pt; }
.totals td { padding: 2.4mm 4mm; border-bottom: .2mm solid #e5e7eb; }
.totals tr.grand td { font-weight: 700; font-size: 11pt; }
.block { margin-top: 5mm; break-inside: avoid; }
.pay { display: inline-block; min-width: 95mm; background: #f4f6fa; border: .2mm solid #e5e7eb; border-radius: 4mm; padding: 4mm 6mm; }
.pay h3 { margin: 0 0 2mm; font-size: 10pt; }
.pay td { padding: .7mm 8mm .7mm 0; }
.footer { margin-top: 8mm; background: #f1f4f8; padding: 6mm 12mm; display: flex; gap: 10mm; align-items: center; break-inside: avoid; }
.footer-text { color: #6b7280; font-size: 8pt; }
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
  /** data:image/svg+xml;base64,… validated as static by the API; older versions may hold png/jpeg. Never a URL. */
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
const SAFE_LOGO = /^data:image\/(svg\+xml|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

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

/** Printed names of tax codes (foreign codes read naturally on the invoice). */
const TAX_NAMES: Record<string, string> = { FOREIGN_VAT: 'VAT', FOREIGN_OTHER: 'Tax' };
const taxName = (code: string) => TAX_NAMES[code] ?? code;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-06-22 → "22 Jun, 2026" (no time zone involved). */
export function longDate(iso: string | null): string {
  if (iso === null) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m === null) return iso;
  return `${String(Number(m[3]))} ${MONTHS[Number(m[2]) - 1] ?? ''}, ${m[1] ?? ''}`;
}

/** Address one part per line, as on the company's existing invoices. */
function addressLines(a: Readonly<Record<string, unknown>> | null): string {
  if (a === null) return '';
  const v = (k: string) => (typeof a[k] === 'string' && a[k] !== '' ? a[k] : null);
  const last = [v('city'), v('postcode')].filter((x) => x !== null).join(' – ');
  return [
    v('line1'),
    v('line2'),
    last === '' ? null : last,
    v('country') === 'IN' ? null : v('country'),
  ]
    .filter((x): x is string => x !== null)
    .map((x) => `<div>${esc(x)}</div>`)
    .join('');
}

export function renderInvoiceHtml(p: SnapshotPayload, options: RenderOptions): string {
  const brand = options.branding ?? DEFAULT_BRANDING;
  const cur = p.document.currency;
  const d = p.document;
  const title = DOC_TITLES[d.type ?? ''] ?? 'Invoice';
  const zero = (v: string | null) => v === null || /^0(\.0+)?$/.test(v);
  /** Non-GST and LUT invoices carry no tax: their tax columns and rows are left out. */
  const hasTax =
    !zero(p.totals.taxTotal) || p.lines.some((l) => l.taxes.length > 0 && !zero(l.taxTotal));
  const rows = p.lines
    .map((l) => {
      const [head = '', ...rest] = l.description.split('\n');
      const sub = rest.join('\n').trim();
      return `<tr>
<td class="desc"><div class="item">${esc(head)}</div>${sub === '' ? '' : `<div class="muted">${esc(sub)}</div>`}${l.sacHsn === null || !brand.showSacHsn ? '' : `<div class="muted small">SAC/HSN ${esc(l.sacHsn)}</div>`}</td>
<td class="c">${esc(plain(l.quantity))}${l.unit === null ? '' : ` <span class="muted small">${esc(l.unit.toLowerCase())}</span>`}</td>
<td class="num">${esc(money(l.unitPrice, cur))}</td>
${hasTax ? `<td class="num">${l.taxes.map((t) => `${esc(taxName(t.code))} ${esc(t.rate)}%: ${esc(money(t.amount, cur))}`).join('<br>')}</td>` : ''}
<td class="num">${esc(money(l.lineTotal, cur))}</td>
</tr>`;
    })
    .join('\n');
  const t = p.totals;
  const totalRow = (label: string, value: string, show = true) =>
    show ? `<tr><td>${esc(label)}</td><td class="num">${esc(money(value, cur))}</td></tr>` : '';
  // Defence in depth: only a hex colour and an inline PNG/JPEG ever reach the page.
  const accent = SAFE_COLOR.test(brand.accentColor)
    ? brand.accentColor
    : DEFAULT_BRANDING.accentColor;
  const logo =
    brand.logoDataUrl !== null && SAFE_LOGO.test(brand.logoDataUrl) ? brand.logoDataUrl : null;
  const bank = brand.showBank ? p.bank : null;
  const supplierName = p.supplier.displayName ?? p.supplier.legalName ?? '';
  const mark =
    logo === null
      ? `<div class="wordmark">${esc(supplierName)}</div>`
      : `<img src="${logo}" alt="Company logo">`;
  const compliance = [
    d.placeOfSupply === null
      ? null
      : `Place of supply: ${esc(d.placeOfSupply === 'OUTSIDE_INDIA' ? 'Outside India' : d.placeOfSupply)}`,
    d.reverseCharge ? '<strong>Tax payable on reverse charge: Yes</strong>' : null,
    options.einvoice === undefined || options.einvoice === null
      ? null
      : `IRN ${esc(options.einvoice.irn)} · Ack. no. ${esc(options.einvoice.acknowledgementNo)}`,
  ].filter((x) => x !== null);
  const bankRow = (label: string, value: string | null) =>
    value === null ? '' : `<tr><td class="muted">${esc(label)}</td><td>${esc(value)}</td></tr>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(d.number)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>${options.fontCss}
${CSS}
:root { --accent: ${accent}; }</style></head>
<body>
${options.watermark === undefined ? '' : `<div class="watermark">${esc(options.watermark)}</div>`}
<header class="top">${mark}</header>
<main class="page">
<div class="titlebar"><h1>${esc(title)}</h1>${d.dueDate === null ? '' : `<span class="pill">Due ${esc(longDate(d.dueDate))}</span>`}</div>
<div class="bar"><span>Invoice #${esc(d.number)}</span><span>Invoice Date ${esc(longDate(d.issueDate))}</span></div>
${compliance.length === 0 ? '' : `<p class="muted small">${compliance.join(' · ')}</p>`}
<section class="cards">
<div class="card"><div class="label">Bill To</div><div class="name">${esc(p.recipient.legalName ?? p.recipient.name)}</div>
${addressLines(p.recipient.billingAddress)}
${p.recipient.taxId === null ? '' : `<div>Tax ID ${esc(p.recipient.taxId)}</div>`}
${p.recipient.contact === null ? '' : `<div class="muted small">Attn: ${esc(p.recipient.contact.name)}${p.recipient.contact.email === null ? '' : ` · ${esc(p.recipient.contact.email)}`}</div>`}</div>
<div class="card"><div class="label">From</div><div class="name">${esc(supplierName)}</div>
${p.supplier.displayName !== null && p.supplier.legalName !== null && p.supplier.legalName !== p.supplier.displayName ? `<div class="small">${esc(p.supplier.legalName)}</div>` : ''}
${addressLines(p.supplier.address)}
${p.supplier.gstin === null ? '' : `<div>GSTIN ${esc(p.supplier.gstin)}</div>`}</div>
</section>
${d.reference === null ? '' : `<section class="project"><div class="label">Project / Reference</div><div class="title">${esc(d.reference)}</div></section>`}
<div class="linebox"><table class="lines">
<thead><tr><th>Service</th><th class="c">Qty</th><th class="num">Rate</th>${hasTax ? '<th class="num">Tax</th>' : ''}<th class="num">Amount</th></tr></thead>
<tbody>
${rows}
</tbody></table></div>
<section class="summary"><table class="totals">
${totalRow('Subtotal', t.gross)}
${totalRow('Discounts', t.lineDiscount, !zero(t.lineDiscount))}
${totalRow('Invoice discount', t.documentDiscount, !zero(t.documentDiscount))}
${totalRow('Taxable value', t.taxable, hasTax)}
${hasTax && brand.showTaxSummary ? p.taxBreakdown.map((b) => totalRow(`${taxName(b.code)} @ ${b.rate}%`, b.amount)).join('\n') : totalRow('Tax', t.taxTotal, hasTax)}
${totalRow('Rounding', t.rounding, !zero(t.rounding))}
<tr class="grand"><td>Total</td><td class="num">${esc(money(t.total, cur))}</td></tr>
</table></section>
${
  bank === null
    ? ''
    : `<section class="block"><div class="pay"><h3>Payment details</h3><table>
${bankRow('Bank Name', bank.bankName)}
${bankRow('IFSC Code', bank.ifsc)}
${bankRow('SWIFT Code', bank.swift)}
${bankRow('Account No.', options.accountNumber ?? bank.maskedAccount)}
${bankRow('Acc Holder Name', bank.holder)}
</table></div></section>`
}
${d.declaration === null ? '' : `<section class="block"><div class="label">Declaration</div><div>${esc(d.declaration)}</div></section>`}
${d.notes === null ? '' : `<section class="block"><div class="label">Notes</div><div>${esc(d.notes)}</div></section>`}
</main>
<footer class="footer"><strong>${esc(supplierName)}</strong>
${[p.supplier.phone, p.supplier.email, p.supplier.website]
  .filter((v) => v !== null)
  .map((v) => `<span>${esc(v)}</span>`)
  .join('\n')}
${brand.footerText === null || brand.footerText === '' ? '' : `<span class="footer-text">${esc(brand.footerText)}</span>`}</footer>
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
