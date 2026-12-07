import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { safeText, toCsv, toXlsx, zip } from '../src/reports/export-files.js';

/** IMP-34 export writers (SR-16.2: escape spreadsheet formulas). */
describe('report export files', () => {
  it('neutralises formula-looking text (OWASP CSV injection)', () => {
    for (const v of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx'])
      expect(safeText(v)).toBe(`'${v}`);
    for (const v of ['Acme', '1+1', 'a=b', '']) expect(safeText(v)).toBe(v);
  });

  it('CSV: header, quoting, BOM, numbers raw only in numeric columns', () => {
    const csv = toCsv({
      name: 'T',
      header: ['Name', 'Amount', 'Ref'],
      types: ['text', 'money', 'text'],
      rows: [
        ['Say "hi", ok', '-100.50', '-100.50'],
        ['=cmd', '=1+2', null],
        ['multi\nline', '12', '0012'],
      ],
    }).toString('utf8');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toEqual([
      'Name,Amount,Ref',
      `"Say ""hi"", ok",-100.50,'-100.50`,
      `'=cmd,'=1+2,`,
      '"multi\nline",12,0012',
      '',
    ]);
  });

  it('XLSX: valid zip with numeric and inline-string cells and no formulas', () => {
    const buf = toXlsx([
      {
        name: 'Aging: [all]',
        header: ['Client', 'Balance'],
        types: ['text', 'money'],
        rows: [
          ['=evil() & <b>', '27450.00'],
          ['Acme', 'not a number'],
        ],
      },
    ]);
    const files = new Map<string, string>();
    let at = 0;
    while (buf.readUInt32LE(at) === 0x04034b50) {
      const size = buf.readUInt32LE(at + 18);
      const n = buf.readUInt16LE(at + 26);
      const name = buf.subarray(at + 30, at + 30 + n).toString();
      const start = at + 30 + n + buf.readUInt16LE(at + 28);
      files.set(name, inflateRawSync(buf.subarray(start, start + size)).toString());
      at = start + size;
    }
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    const sheet = files.get('xl/worksheets/sheet1.xml') ?? '';
    expect(sheet).toContain('<c r="B2"><v>27450.00</v></c>');
    expect(sheet).toContain("'=evil() &amp; &lt;b&gt;");
    expect(sheet).toContain('<c r="B3" t="inlineStr"><is><t xml:space="preserve">not a number');
    expect(sheet).not.toContain('<f>');
    // Sheet names may not contain []:*?/\ and are at most 31 characters.
    expect(files.get('xl/workbook.xml')).toContain('name="Aging   all "');
    // Deterministic bytes for identical input.
    expect(toXlsx([{ name: 'A', header: ['x'], types: ['text'], rows: [] }])).toEqual(
      toXlsx([{ name: 'A', header: ['x'], types: ['text'], rows: [] }]),
    );
  });

  it('zip: end-of-central-directory points at every entry', () => {
    const z = zip([
      { name: 'a.txt', data: Buffer.from('hello') },
      { name: 'b/c.txt', data: Buffer.from('world') },
    ]);
    const eocd = z.length - 22;
    expect(z.readUInt32LE(eocd)).toBe(0x06054b50);
    expect(z.readUInt16LE(eocd + 10)).toBe(2);
    const dirAt = z.readUInt32LE(eocd + 16);
    expect(z.readUInt32LE(dirAt)).toBe(0x02014b50);
  });
});
