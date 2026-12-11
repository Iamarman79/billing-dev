import { describe, expect, it } from 'vitest';
import { checkCustomTemplate, renderCustomTemplate, sampleInvoice } from '../src/index.js';

const HTML = `<!DOCTYPE html><html><head><style>td{padding:4px}</style></head><body>
<h1>{{invoice.title}} {{invoice.number}}</h1><p>{{client.name}}</p>
<table>{{#each lines}}<tr><td>{{title}}</td><td>{{amount}}</td></tr>{{/each}}</table>
{{#if totals.tax}}<p>Tax {{totals.tax}}</p>{{/if}}
{{#each taxes}}<p>{{name}} @ {{rate}}</p>{{/each}}
<p>Total {{totals.total}}</p><p>{{bank.account}}</p></body></html>`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297">
<text x="10" y="10">{{invoice.number}}</text>
<text x="10" y="30">{{lines.1.description}}</text><text x="150" y="30">{{lines.1.amount}}</text>
<text x="10" y="40">{{lines.2.description}}</text>
<text x="150" y="280">{{totals.total}}</text></svg>`;
const opts = { fontCss: '' };

describe('uploaded templates', () => {
  it('fills an HTML template; every value is escaped', () => {
    expect(checkCustomTemplate('HTML', HTML).ok).toBe(true);
    const p = sampleInvoice();
    const evil = { ...p, recipient: { ...p.recipient, name: '<script>x</script>' } };
    const html = renderCustomTemplate('HTML', HTML, evil, {
      ...opts,
      accountNumber: '123456789012',
    });
    expect(html).toContain(`Tax Invoice ${p.document.number}`);
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html.match(/<tr>/g)?.length).toBe(p.lines.length);
    expect(html).toContain('CGST @ 9%');
    expect(html).toContain('123456789012');
    expect(html).not.toContain('{{');
  });

  it('refuses anything that is not static or uses unknown fields', () => {
    const bad = (s: string) =>
      checkCustomTemplate('HTML', `${s}{{#each lines}}{{amount}}{{/each}}`);
    for (const s of [
      '<script>alert(1)</script>',
      '<img src="https://evil.example/x.png">',
      '<div onclick="x()">',
      '<link rel="stylesheet" href="https://evil.example/a.css">',
      '<style>@import url(https://evil.example/a.css)</style>',
      '<div style="background:url(https://evil.example/a)">',
      '<iframe src="x"></iframe>',
      '<a href="javascript:x">',
      '<meta http-equiv="refresh" content="0;url=x">',
    ])
      expect(bad(s).ok, s).toBe(false);
    const unknown = bad('{{client.password}}');
    expect(unknown.errors).toContain('Unknown placeholder {{client.password}}.');
    expect(bad('{{#if invoice.notes}}').ok).toBe(false);
    expect(checkCustomTemplate('HTML', '<p>{{invoice.number}}</p>').errors[0]).toMatch(
      /#each lines/,
    );
    expect(bad('<img src="{{logo}}" alt="">').ok).toBe(true);
  });

  it('SVG templates use fixed line slots and refuse invoices with more lines', () => {
    const c = checkCustomTemplate('SVG', SVG);
    expect(c).toMatchObject({ ok: true, lineSlots: 2 });
    const p = sampleInvoice();
    const html = renderCustomTemplate('SVG', SVG, { ...p, lines: p.lines.slice(0, 1) }, opts);
    expect(html).toContain('<svg');
    expect(html).toContain(p.document.number);
    const many = { ...p, lines: [...p.lines, ...p.lines, ...p.lines] };
    expect(() => renderCustomTemplate('SVG', SVG, many, opts)).toThrow(/line slots/);
    expect(checkCustomTemplate('SVG', '<svg><script/></svg>').ok).toBe(false);
    expect(checkCustomTemplate('SVG', `<svg>{{#each lines}}{{amount}}{{/each}}</svg>`).ok).toBe(
      false,
    );
  });

  it('adds a watermark only to previews', () => {
    const html = renderCustomTemplate('HTML', HTML, sampleInvoice(), {
      ...opts,
      watermark: 'PREVIEW',
    });
    expect(html).toContain('PREVIEW');
    expect(renderCustomTemplate('HTML', HTML, sampleInvoice(), opts)).not.toContain('PREVIEW');
  });
});
