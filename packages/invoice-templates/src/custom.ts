import { createHash } from 'node:crypto';
import { type SnapshotPayload, esc, longDate, money } from './invoice.js';

/**
 * Uploaded invoice templates (HTML or static SVG). A template is text with
 * placeholders; it never calculates anything: every value comes from the frozen
 * invoice snapshot and is HTML/XML-escaped. Syntax:
 *   {{field}}                         a value (escaped)
 *   {{#each lines}} … {{/each}}       repeat per line (HTML); also {{#each taxes}}
 *   {{#if field}} … {{/if}}           only when the value is not empty
 *   {{lines.3.amount}}                a fixed line slot (SVG; one page)
 */
export type CustomTemplateFormat = 'HTML' | 'SVG';

export const TEMPLATE_FIELDS: Readonly<Record<string, string>> = {
  'invoice.title': 'Tax Invoice, Bill of Supply, Invoice (Export) or Invoice',
  'invoice.number': 'Invoice number',
  'invoice.issueDate': 'Issue date, e.g. 22 Jun, 2026',
  'invoice.dueDate': 'Due date',
  'invoice.currency': 'Currency code, e.g. INR',
  'invoice.placeOfSupply': 'Place of supply',
  'invoice.reverseCharge': '"Yes" when tax is payable on reverse charge, else empty',
  'invoice.reference': 'Project / reference',
  'invoice.notes': 'Notes',
  'invoice.declaration': 'Declaration (e.g. LUT or exemption note)',
  'invoice.irn': 'E-invoice IRN (when registered)',
  'invoice.ackNo': 'E-invoice acknowledgement number',
  logo: 'Your logo from Settings (use as <img src="{{logo}}">)',
  'seller.name': 'Your trading name',
  'seller.legalName': 'Your legal name',
  'seller.address': 'Your address on one line',
  'seller.email': 'Your email',
  'seller.phone': 'Your phone',
  'seller.website': 'Your website',
  'seller.gstin': 'Your GSTIN',
  'client.name': 'Client name',
  'client.legalName': 'Client legal name',
  'client.address': 'Client billing address on one line',
  'client.country': 'Client country code',
  'client.taxId': 'Client GSTIN / tax ID',
  'client.contactName': 'Client contact name',
  'client.contactEmail': 'Client contact email',
  'totals.subtotal': 'Total before discounts',
  'totals.discount': 'Total discount',
  'totals.taxable': 'Taxable value',
  'totals.tax': 'Total tax',
  'totals.rounding': 'Rounding',
  'totals.total': 'Amount due',
  'bank.name': 'Bank name',
  'bank.holder': 'Account holder name',
  'bank.account': 'Account number',
  'bank.ifsc': 'IFSC code',
  'bank.swift': 'SWIFT code',
};
export const LINE_FIELDS: Readonly<Record<string, string>> = {
  position: 'Line number',
  title: 'First line of the description',
  details: 'Rest of the description',
  description: 'Whole description',
  sacHsn: 'SAC/HSN code',
  unit: 'Unit',
  quantity: 'Quantity',
  unitPrice: 'Unit price',
  taxable: 'Taxable value',
  taxRate: 'Tax rates, e.g. CGST 9% + SGST 9%',
  tax: 'Tax amount',
  amount: 'Line total',
};
export const TAX_FIELDS: Readonly<Record<string, string>> = {
  name: 'Tax name, e.g. CGST',
  rate: 'Rate, e.g. 9%',
  amount: 'Amount',
};

export const CUSTOM_TEMPLATE_MAX_BYTES = 512 * 1024;
export const SVG_MAX_SLOTS = 50;

/** Things a template may never contain (static output only; nothing loaded from outside). */
const FORBIDDEN: readonly [RegExp, string][] = [
  [/<!DOCTYPE\s+(?!html\s*>)|<!ENTITY/i, 'declarations other than <!DOCTYPE html>'],
  [/<\s*script/i, 'scripts'],
  [/<\s*(iframe|frame|embed|object|applet|portal)\b/i, 'embedded pages'],
  [/<\s*(form|input|button|textarea|select)\b/i, 'forms'],
  [/<\s*(link|base)\b/i, 'external stylesheets or links'],
  [/<\s*meta\b[^>]*http-equiv/i, 'refresh or redirect tags'],
  [/<\s*foreignObject/i, 'embedded HTML inside SVG'],
  [/<\s*(animate\w*|set)\b/i, 'animation'],
  [/\son[a-z]+\s*=/i, 'event handlers (onclick, onload …)'],
  [/javascript:|vbscript:/i, 'scripts'],
  [/@import/i, 'external styles'],
  [/(?:xlink:)?href\s*=\s*["']\s*(?!#|\{\{\s*logo\s*\}\})/i, 'links to other files or sites'],
  [
    /\s(?:src|srcset|poster|background)\s*=\s*["']\s*(?!data:image\/|\{\{\s*logo\s*\}\})/i,
    'images from other files or sites (use {{logo}} or an inline data: image)',
  ],
  [/url\(\s*["']?\s*(?!#|data:image\/|data:font\/)/i, 'external references in styles'],
];

export interface TemplateCheck {
  readonly ok: boolean;
  readonly errors: readonly string[];
  /** SVG: number of fixed line slots used ({{lines.N.…}}); HTML: null. */
  readonly lineSlots: number | null;
  readonly contentHash: string;
}

const TOKEN = /\{\{\s*([#/]?)([a-zA-Z0-9_.]+)?\s*([a-zA-Z0-9_.]*)\s*\}\}/g;

/** Validates an uploaded template; every problem is reported in plain words. */
export function checkCustomTemplate(format: CustomTemplateFormat, source: string): TemplateCheck {
  const errors: string[] = [];
  const contentHash = createHash('sha256').update(format).update('\0').update(source).digest('hex');
  if (Buffer.byteLength(source) > CUSTOM_TEMPLATE_MAX_BYTES)
    errors.push('The template must be 512 KB or smaller.');
  if (source.trim() === '') errors.push('The template is empty.');
  for (const [re, what] of FORBIDDEN) if (re.test(source)) errors.push(`Not allowed: ${what}.`);
  if (format === 'SVG' && !/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(source))
    errors.push('An SVG template must start with <svg>.');
  if (
    format === 'HTML' &&
    !/\{\{\s*#each\s+lines\s*\}\}/.test(source) &&
    !/\{\{\s*lines\.\d+\./.test(source)
  )
    errors.push('Add {{#each lines}} … {{/each}} so the invoice lines are printed.');
  if (format === 'SVG' && /\{\{\s*#each/.test(source))
    errors.push(
      'SVG templates are one page: use fixed slots such as {{lines.1.amount}} instead of {{#each}}.',
    );

  const stack: string[] = [];
  let slots = 0;
  const unknown = new Set<string>();
  for (const m of source.matchAll(TOKEN)) {
    const [, sigil, name = '', arg = ''] = m;
    if (sigil === '#') {
      if (name === 'each' && (arg === 'lines' || arg === 'taxes')) {
        if (stack.some((s) => s.startsWith('each')))
          errors.push('{{#each}} cannot be placed inside another {{#each}}.');
        stack.push(`each:${arg}`);
      } else if (name === 'if' && arg !== '') {
        if (!known(arg, stack)) unknown.add(arg);
        stack.push('if');
      } else
        errors.push(
          `Unknown block {{#${name} ${arg}}}. Use {{#each lines}}, {{#each taxes}} or {{#if field}}.`,
        );
    } else if (sigil === '/') {
      const open = stack.pop();
      if (open === undefined || !open.startsWith(name))
        errors.push(`{{/${name}}} does not close an open block.`);
    } else if (arg !== '') errors.push(`Unexpected "{{${name} ${arg}}}".`);
    else {
      const slot = /^lines\.(\d+)\.([a-zA-Z]+)$/.exec(name);
      if (slot !== null) {
        const n = Number(slot[1]);
        if (n < 1 || n > SVG_MAX_SLOTS)
          errors.push(`Line slot ${String(n)} is out of range (1–${String(SVG_MAX_SLOTS)}).`);
        if (!((slot[2] ?? '') in LINE_FIELDS)) unknown.add(name);
        slots = Math.max(slots, n);
      } else if (!known(name, stack)) unknown.add(name);
    }
  }
  if (stack.length > 0) errors.push('A {{#each}} or {{#if}} block is never closed.');
  for (const u of unknown) errors.push(`Unknown placeholder {{${u}}}.`);
  if (/\{\{(?![^{}]*\}\})/.test(source)) errors.push('A "{{" is not closed with "}}".');
  if (format === 'SVG' && slots === 0)
    errors.push('Add at least one line slot, e.g. {{lines.1.description}}.');
  return {
    ok: errors.length === 0,
    errors,
    lineSlots: format === 'SVG' ? slots : null,
    contentHash,
  };
}

function known(name: string, stack: readonly string[]): boolean {
  if (name in TEMPLATE_FIELDS) return true;
  const inEach = stack.find((s) => s.startsWith('each:'));
  if (inEach === 'each:lines') return name in LINE_FIELDS;
  if (inEach === 'each:taxes') return name in TAX_FIELDS;
  return false;
}

const DOC_TITLES: Record<string, string> = {
  TAX_INVOICE: 'Tax Invoice',
  BILL_OF_SUPPLY: 'Bill of Supply',
  EXPORT_INVOICE: 'Invoice (Export)',
};
const TAX_NAMES: Record<string, string> = { FOREIGN_VAT: 'VAT', FOREIGN_OTHER: 'Tax' };

function oneLine(a: Readonly<Record<string, unknown>> | null): string {
  if (a === null) return '';
  return ['line1', 'line2', 'city', 'state', 'postcode', 'country']
    .map((k) => a[k])
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .join(', ');
}

export interface CustomRenderOptions {
  readonly fontCss: string;
  readonly accountNumber?: string | null;
  readonly logoDataUrl?: string | null;
  readonly einvoice?: { readonly irn: string; readonly acknowledgementNo: string } | null;
  readonly watermark?: string;
}

/** Field values for one invoice (all plain text; escaped when placed). */
export function templateValues(p: SnapshotPayload, o: CustomRenderOptions) {
  const d = p.document;
  const cur = d.currency;
  const m = (x: string | null) => money(x, cur);
  const top: Record<string, string> = {
    'invoice.title': DOC_TITLES[d.type ?? ''] ?? 'Invoice',
    'invoice.number': d.number,
    'invoice.issueDate': longDate(d.issueDate),
    'invoice.dueDate': longDate(d.dueDate),
    'invoice.currency': cur,
    'invoice.placeOfSupply':
      d.placeOfSupply === 'OUTSIDE_INDIA' ? 'Outside India' : (d.placeOfSupply ?? ''),
    'invoice.reverseCharge': d.reverseCharge ? 'Yes' : '',
    'invoice.reference': d.reference ?? '',
    'invoice.notes': d.notes ?? '',
    'invoice.declaration': d.declaration ?? '',
    'invoice.irn': o.einvoice?.irn ?? '',
    'invoice.ackNo': o.einvoice?.acknowledgementNo ?? '',
    logo:
      o.logoDataUrl !== null &&
      o.logoDataUrl !== undefined &&
      /^data:image\/(svg\+xml|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(o.logoDataUrl)
        ? o.logoDataUrl
        : '',
    'seller.name': p.supplier.displayName ?? p.supplier.legalName ?? '',
    'seller.legalName': p.supplier.legalName ?? '',
    'seller.address': oneLine(p.supplier.address),
    'seller.email': p.supplier.email ?? '',
    'seller.phone': p.supplier.phone ?? '',
    'seller.website': p.supplier.website ?? '',
    'seller.gstin': p.supplier.gstin ?? '',
    'client.name': p.recipient.name ?? p.recipient.legalName ?? '',
    'client.legalName': p.recipient.legalName ?? '',
    'client.address': oneLine(p.recipient.billingAddress),
    'client.country': p.recipient.country ?? '',
    'client.taxId': p.recipient.taxId ?? '',
    'client.contactName': p.recipient.contact?.name ?? '',
    'client.contactEmail': p.recipient.contact?.email ?? '',
    'totals.subtotal': m(p.totals.gross),
    'totals.discount': m(
      Number(p.totals.lineDiscount) + Number(p.totals.documentDiscount) === 0
        ? null
        : addDecimals(p.totals.lineDiscount, p.totals.documentDiscount),
    ),
    'totals.taxable': m(p.totals.taxable),
    'totals.tax': Number(p.totals.taxTotal) === 0 ? '' : m(p.totals.taxTotal),
    'totals.rounding': Number(p.totals.rounding) === 0 ? '' : m(p.totals.rounding),
    'totals.total': m(p.totals.total),
    'bank.name': p.bank?.bankName ?? '',
    'bank.holder': p.bank?.holder ?? '',
    'bank.account': p.bank === null ? '' : (o.accountNumber ?? p.bank.maskedAccount),
    'bank.ifsc': p.bank?.ifsc ?? '',
    'bank.swift': p.bank?.swift ?? '',
  };
  const lines = p.lines.map((l): Record<string, string> => {
    const [title = '', ...rest] = l.description.split('\n');
    return {
      position: String(l.position),
      title,
      details: rest.join(' ').trim(),
      description: l.description,
      sacHsn: l.sacHsn ?? '',
      unit: l.unit ?? '',
      quantity: l.quantity ?? '',
      unitPrice: m(l.unitPrice),
      taxable: m(l.taxable),
      taxRate: l.taxes
        .filter((t) => Number(t.rate) > 0)
        .map((t) => `${TAX_NAMES[t.code] ?? t.code} ${t.rate}%`)
        .join(' + '),
      tax: Number(l.taxTotal ?? '0') === 0 ? '' : m(l.taxTotal),
      amount: m(l.lineTotal),
    };
  });
  const taxes = p.taxBreakdown
    .filter((t) => Number(t.amount) !== 0)

    .map((t): Record<string, string> => ({
      name: TAX_NAMES[t.code] ?? t.code,
      rate: `${t.rate}%`,
      amount: m(t.amount),
    }));
  return { top, lines, taxes };
}

/** Exact sum of two decimal strings (no floating point). */
function addDecimals(a: string, b: string): string {
  const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0);
  const big = (x: string) => {
    const [i = '0', f = ''] = x.split('.');
    return BigInt(i + f.padEnd(scale, '0'));
  };
  const s = (big(a) + big(b)).toString().padStart(scale + 1, '0');
  return scale === 0 ? s : `${s.slice(0, -scale)}.${s.slice(-scale)}`;
}

/** Fills placeholders. Values are escaped; the template text itself was checked at upload. */
function fill(source: string, values: ReturnType<typeof templateValues>): string {
  const lookup = (name: string, scope: Record<string, string> | null): string => {
    if (scope !== null && name in scope) return scope[name] ?? '';
    const slot = /^lines\.(\d+)\.([a-zA-Z]+)$/.exec(name);
    if (slot !== null) return values.lines[Number(slot[1]) - 1]?.[slot[2] ?? ''] ?? '';
    return values.top[name] ?? '';
  };
  const ifs = (text: string, scope: Record<string, string> | null): string => {
    let prev;
    let out = text;
    do {
      prev = out;
      out = out.replace(
        /\{\{\s*#if\s+([a-zA-Z0-9_.]+)\s*\}\}((?:(?!\{\{\s*#if\s)[\s\S])*?)\{\{\s*\/if\s*\}\}/g,
        (_, name: string, body: string) => (lookup(name, scope) === '' ? '' : body),
      );
    } while (out !== prev);
    return out;
  };
  const vars = (text: string, scope: Record<string, string> | null) =>
    ifs(text, scope).replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, name: string) =>
      esc(lookup(name, scope)),
    );
  const expanded = source.replace(
    /\{\{\s*#each\s+(lines|taxes)\s*\}\}([\s\S]*?)\{\{\s*\/each\s*\}\}/g,
    (_, list: 'lines' | 'taxes', body: string) =>
      values[list].map((row) => vars(body, row)).join(''),
  );
  return vars(expanded, null);
}

/** A complete, self-contained HTML page for the PDF renderer or the preview. */
export function renderCustomTemplate(
  format: CustomTemplateFormat,
  source: string,
  p: SnapshotPayload,
  o: CustomRenderOptions,
): string {
  const check = checkCustomTemplate(format, source);
  if (!check.ok) throw new Error(`Invalid template: ${check.errors.join(' ')}`);
  if (check.lineSlots !== null && p.lines.length > check.lineSlots)
    throw Object.assign(
      new Error(
        `This SVG template has ${String(check.lineSlots)} line slots; the invoice has ${String(p.lines.length)} lines.`,
      ),
      { code: 'TEMPLATE_SLOTS' },
    );
  const body = fill(source, templateValues(p, o));
  const watermark =
    o.watermark === undefined
      ? ''
      : `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;font:700 96px sans-serif;color:rgba(0,0,0,.08);transform:rotate(-30deg)">${esc(o.watermark)}</div>`;
  const fonts = `<style>${o.fontCss}</style>`;
  if (format === 'SVG')
    return `<!DOCTYPE html><html><head><meta charset="utf-8">${fonts}<style>@page{size:A4;margin:0}html,body{margin:0}body>svg{width:210mm;height:297mm;display:block}</style></head><body>${body}${watermark}</body></html>`;
  if (/<html[\s>]/i.test(body))
    return body
      .replace(/<head([^>]*)>/i, `<head$1><meta charset="utf-8">${fonts}`)
      .replace(/<\/body>/i, `${watermark}</body>`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${fonts}</head><body>${body}${watermark}</body></html>`;
}
