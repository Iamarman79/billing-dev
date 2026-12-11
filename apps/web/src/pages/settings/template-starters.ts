/** Starter templates offered for download in Settings → Invoice template. */
export const STARTER_HTML = `<!DOCTYPE html>
<html>
<head>
<style>
  @page { size: A4; margin: 14mm 14mm 18mm; }
  body { font-family: 'Noto Sans', sans-serif; font-size: 10pt; color: #1f2937; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; }
  .top img { max-height: 48px; }
  h1 { font-size: 22pt; margin: 0; color: #1d4ed8; }
  .cards { display: flex; gap: 12px; margin: 16px 0; }
  .card { flex: 1; border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px; }
  .label { font-size: 8pt; text-transform: uppercase; color: #6b7280; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 8pt; color: #6b7280; border-bottom: 1px solid #e5e7eb; padding: 6px; }
  td { padding: 6px; border-bottom: 1px solid #f3f4f6; vertical-align: top; }
  .num { text-align: right; }
  .muted { color: #6b7280; }
  .totals { margin-left: auto; width: 45%; margin-top: 12px; }
  .totals td { border: none; }
  .due td { font-weight: 700; font-size: 12pt; border-top: 2px solid #1d4ed8; }
</style>
</head>
<body>
  <div class="top">
    <div>
      {{#if logo}}<img src="{{logo}}" alt="Logo">{{/if}}
      <div><strong>{{seller.name}}</strong></div>
      <div class="muted">{{seller.address}}</div>
      {{#if seller.gstin}}<div class="muted">GSTIN {{seller.gstin}}</div>{{/if}}
    </div>
    <div style="text-align:right">
      <h1>{{invoice.title}}</h1>
      <div>{{invoice.number}}</div>
    </div>
  </div>

  <div class="cards">
    <div class="card">
      <div class="label">Bill to</div>
      <strong>{{client.name}}</strong>
      <div class="muted">{{client.address}}</div>
      {{#if client.taxId}}<div class="muted">Tax ID {{client.taxId}}</div>{{/if}}
    </div>
    <div class="card">
      <div class="label">Issued</div><div>{{invoice.issueDate}}</div>
      <div class="label">Due</div><div>{{invoice.dueDate}}</div>
      {{#if invoice.placeOfSupply}}<div class="label">Place of supply</div><div>{{invoice.placeOfSupply}}</div>{{/if}}
    </div>
  </div>
  {{#if invoice.reference}}<p><span class="label">Project / Reference</span><br>{{invoice.reference}}</p>{{/if}}

  <table>
    <thead><tr><th>#</th><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Tax</th><th class="num">Amount</th></tr></thead>
    <tbody>
      {{#each lines}}
      <tr>
        <td>{{position}}</td>
        <td><strong>{{title}}</strong><div class="muted">{{details}}</div>{{#if sacHsn}}<div class="muted">SAC/HSN {{sacHsn}}</div>{{/if}}</td>
        <td class="num">{{quantity}}</td>
        <td class="num">{{unitPrice}}</td>
        <td class="num">{{taxRate}}</td>
        <td class="num">{{amount}}</td>
      </tr>
      {{/each}}
    </tbody>
  </table>

  <table class="totals">
    <tr><td>Subtotal</td><td class="num">{{totals.taxable}}</td></tr>
    {{#each taxes}}<tr><td>{{name}} @ {{rate}}</td><td class="num">{{amount}}</td></tr>{{/each}}
    {{#if totals.rounding}}<tr><td>Rounding</td><td class="num">{{totals.rounding}}</td></tr>{{/if}}
    <tr class="due"><td>Amount due</td><td class="num">{{totals.total}}</td></tr>
  </table>

  {{#if invoice.reverseCharge}}<p><strong>Tax payable on reverse charge: Yes</strong></p>{{/if}}
  {{#if invoice.declaration}}<p>{{invoice.declaration}}</p>{{/if}}
  {{#if invoice.irn}}<p class="muted">IRN {{invoice.irn}} · Ack. no. {{invoice.ackNo}}</p>{{/if}}

  {{#if bank.name}}
  <div class="card" style="margin-top:16px">
    <div class="label">Payment details</div>
    <div>Bank: {{bank.name}}</div>
    <div>Account: {{bank.account}}</div>
    <div>Holder: {{bank.holder}}</div>
    {{#if bank.ifsc}}<div>IFSC: {{bank.ifsc}}</div>{{/if}}
    {{#if bank.swift}}<div>SWIFT: {{bank.swift}}</div>{{/if}}
  </div>
  {{/if}}
  {{#if invoice.notes}}<p class="muted">{{invoice.notes}}</p>{{/if}}
</body>
</html>
`;

const svgLines = Array.from({ length: 8 }, (_, i) => {
  const n = i + 1;
  const y = 118 + i * 10;
  return `  <text x="14" y="${String(y)}">{{lines.${String(n)}.title}}</text>
  <text x="130" y="${String(y)}" text-anchor="end">{{lines.${String(n)}.quantity}}</text>
  <text x="160" y="${String(y)}" text-anchor="end">{{lines.${String(n)}.unitPrice}}</text>
  <text x="196" y="${String(y)}" text-anchor="end">{{lines.${String(n)}.amount}}</text>`;
}).join('\n');

export const STARTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297" font-family="Noto Sans, sans-serif" font-size="4">
  <rect width="210" height="297" fill="#ffffff"/>
  <text x="14" y="24" font-size="9" font-weight="700" fill="#1d4ed8">{{invoice.title}}</text>
  <text x="196" y="24" text-anchor="end">{{invoice.number}}</text>
  <text x="14" y="34" font-weight="700">{{seller.name}}</text>
  <text x="14" y="40" fill="#6b7280">{{seller.address}}</text>
  <text x="14" y="46" fill="#6b7280">GSTIN {{seller.gstin}}</text>
  <text x="14" y="62" fill="#6b7280" font-size="3">BILL TO</text>
  <text x="14" y="68" font-weight="700">{{client.name}}</text>
  <text x="14" y="74" fill="#6b7280">{{client.address}}</text>
  <text x="140" y="62" fill="#6b7280" font-size="3">ISSUED</text>
  <text x="140" y="68">{{invoice.issueDate}}</text>
  <text x="170" y="62" fill="#6b7280" font-size="3">DUE</text>
  <text x="170" y="68">{{invoice.dueDate}}</text>
  <line x1="14" y1="104" x2="196" y2="104" stroke="#e5e7eb" stroke-width="0.4"/>
  <text x="14" y="101" fill="#6b7280" font-size="3">DESCRIPTION</text>
  <text x="130" y="101" fill="#6b7280" font-size="3" text-anchor="end">QTY</text>
  <text x="160" y="101" fill="#6b7280" font-size="3" text-anchor="end">RATE</text>
  <text x="196" y="101" fill="#6b7280" font-size="3" text-anchor="end">AMOUNT</text>
${svgLines}
  <line x1="120" y1="205" x2="196" y2="205" stroke="#e5e7eb" stroke-width="0.4"/>
  <text x="120" y="212">Taxable value</text><text x="196" y="212" text-anchor="end">{{totals.taxable}}</text>
  <text x="120" y="219">Tax</text><text x="196" y="219" text-anchor="end">{{totals.tax}}</text>
  <text x="120" y="230" font-size="5" font-weight="700">Amount due</text>
  <text x="196" y="230" font-size="5" font-weight="700" text-anchor="end">{{totals.total}}</text>
  <text x="14" y="250" fill="#6b7280" font-size="3">PAYMENT DETAILS</text>
  <text x="14" y="256">{{bank.name}} · {{bank.account}}{{#if bank.ifsc}} · IFSC {{bank.ifsc}}{{/if}}{{#if bank.swift}} · SWIFT {{bank.swift}}{{/if}}</text>
  <text x="14" y="270" fill="#6b7280">{{invoice.declaration}}</text>
</svg>
`;

/** The most-used fields, shown on the upload card (the API holds the full list). */
export const FIELD_HELP: readonly [string, string][] = [
  ['{{invoice.number}}, {{invoice.issueDate}}, {{invoice.dueDate}}', 'Invoice number and dates'],
  ['{{invoice.title}}', 'Tax Invoice, Bill of Supply, Invoice (Export) …'],
  [
    '{{invoice.reference}}, {{invoice.declaration}}, {{invoice.notes}}',
    'Reference, LUT/exemption note, notes',
  ],
  ['{{seller.name}}, {{seller.address}}, {{seller.gstin}}', 'Your company'],
  ['{{client.name}}, {{client.address}}, {{client.taxId}}', 'The client'],
  [
    '{{#each lines}} {{title}} {{details}} {{quantity}} {{unitPrice}} {{taxRate}} {{amount}} {{/each}}',
    'One row per line (HTML)',
  ],
  ['{{lines.1.title}}, {{lines.1.amount}} …', 'Fixed line slots (SVG)'],
  ['{{#each taxes}} {{name}} {{rate}} {{amount}} {{/each}}', 'Tax lines, e.g. CGST @ 9%'],
  ['{{totals.taxable}}, {{totals.tax}}, {{totals.total}}', 'Totals (calculated by the system)'],
  ['{{bank.name}}, {{bank.account}}, {{bank.ifsc}}, {{bank.swift}}', 'Payment details'],
  ['{{logo}}', 'Your logo: <img src="{{logo}}">'],
  ['{{#if field}} … {{/if}}', 'Only when the field has a value'],
];
