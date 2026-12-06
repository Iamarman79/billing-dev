import { describe, expect, it } from 'vitest';
import {
  type CalcInput,
  type CalcLine,
  CalculationError,
  calculate,
  convert,
  parseDecimal,
} from '../src/index.js';

/**
 * IMP-12 acceptance: "Finance-approved fixtures including ties and JPY, no binary-float
 * totals; deterministic output" (SR-05.2/4; AT-05/08).
 * The SRS §07 fixtures are PROPOSED; finance approval of the expected values is pending.
 */
const INR = { code: 'INR', minorUnits: 2 };
const JPY = { code: 'JPY', minorUnits: 0 };
const INTRA = [
  { code: 'CGST', rate: '9' },
  { code: 'SGST', rate: '9' },
];
const INTER = [{ code: 'IGST', rate: '18' }];

const line = (
  id: string,
  quantity: string,
  unitPrice: string,
  extra: Partial<CalcLine> = {},
): CalcLine => ({
  id,
  quantity,
  unitPrice,
  components: INTRA,
  ...extra,
});

function issuesOf(input: CalcInput) {
  try {
    calculate(input);
  } catch (error) {
    if (error instanceof CalculationError) return error.issues.map((i) => `${i.path}:${i.code}`);
    throw error;
  }
  return [];
}

describe('SRS-005 §07 fixtures (proposed; pending finance approval)', () => {
  it('10,000 INR, 18% intra-state → CGST 900 + SGST 900, total 11,800', () => {
    const r = calculate({ currency: INR, lines: [line('a', '1', '10000')] });
    expect(r.lines[0]?.components.map((c) => [c.code, c.amount])).toEqual([
      ['CGST', '900.00'],
      ['SGST', '900.00'],
    ]);
    expect(r.totals).toEqual({
      gross: '10000.00',
      lineDiscount: '0.00',
      documentDiscount: '0.00',
      taxable: '10000.00',
      taxTotal: '1800.00',
      rounding: '0.00',
      total: '11800.00',
    });
  });

  it('10,000 INR, 18% inter-state → IGST 1,800, total 11,800', () => {
    const r = calculate({ currency: INR, lines: [line('a', '1', '10000', { components: INTER })] });
    expect(r.taxBreakdown).toEqual([{ code: 'IGST', rate: '18', amount: '1800.00' }]);
    expect(r.totals.total).toBe('11800.00');
  });

  it('10,000 with a 10% discount → base 9,000; 810 + 810; total 10,620 (line or document)', () => {
    const asLine = calculate({
      currency: INR,
      lines: [line('a', '1', '10000', { discount: { kind: 'PERCENT', value: '10' } })],
    });
    const asDoc = calculate({
      currency: INR,
      lines: [line('a', '1', '10000')],
      documentDiscount: { kind: 'PERCENT', value: '10' },
    });
    for (const r of [asLine, asDoc]) {
      expect(r.totals.taxable).toBe('9000.00');
      expect(r.taxBreakdown.map((t) => t.amount)).toEqual(['810.00', '810.00']);
      expect(r.totals.total).toBe('10620.00');
    }
  });

  it('three equal lines with a 0.01 document discount → exactly 0.01, on one stable line', () => {
    const lines = [line('c', '1', '100'), line('a', '1', '100'), line('b', '1', '100')];
    const r = calculate({
      currency: INR,
      lines,
      documentDiscount: { kind: 'AMOUNT', value: '0.01' },
    });
    expect(r.lines.map((l) => [l.id, l.allocatedDiscount])).toEqual([
      ['c', '0.00'],
      ['a', '0.01'], // tie broken by the smallest line id
      ['b', '0.00'],
    ]);
    expect(r.totals.documentDiscount).toBe('0.01');
    expect(r.totals.taxable).toBe('299.99');
  });

  it('zero-rated export USD 2,000 at 85 INR/USD → tax 0; reporting 170,000 INR', () => {
    const r = calculate({
      currency: { code: 'USD', minorUnits: 2 },
      lines: [line('a', '1', '2000', { components: [] })],
    });
    expect(r.totals.taxTotal).toBe('0.00');
    expect(r.totals.total).toBe('2000.00');
    expect(convert(r.totals.total, '85', 2)).toBe('170000.00');
  });
});

describe('rounding, ties and minor units', () => {
  it('rounds each component half-up: 0.50 × 9% = 0.045 → 0.05', () => {
    const r = calculate({ currency: INR, lines: [line('a', '1', '0.50')] });
    expect(r.lines[0]?.components.map((c) => c.amount)).toEqual(['0.05', '0.05']);
    expect(r.totals.total).toBe('0.60');
  });

  it('rounds the line gross before tax: 0.333333 × 3 = 0.999999 → 1.00', () => {
    const r = calculate({ currency: INR, lines: [line('a', '0.333333', '3')] });
    expect(r.lines[0]?.gross).toBe('1.00');
  });

  it('JPY has no minor units: 1,235 × 10% = 123.5 → 124 (tie up)', () => {
    const r = calculate({
      currency: JPY,
      lines: [line('a', '1', '1235', { components: [{ code: 'FOREIGN_VAT', rate: '10' }] })],
    });
    expect(r.totals).toMatchObject({ taxable: '1235', taxTotal: '124', total: '1359' });
    const r2 = calculate({
      currency: JPY,
      lines: [line('a', '3', '333.5', { components: [{ code: 'FOREIGN_VAT', rate: '10' }] })],
    });
    expect(r2.lines[0]).toMatchObject({ gross: '1001', taxTotal: '100', lineTotal: '1101' }); // 1000.5 → 1001
  });

  it('JPY rejects fractional discount amounts', () => {
    expect(
      issuesOf({
        currency: JPY,
        lines: [line('a', '1', '1000')],
        documentDiscount: { kind: 'AMOUNT', value: '0.5' },
      }),
    ).toEqual(['documentDiscount.value:scale']);
  });

  it('allocates leftovers by largest remainder, then by line id', () => {
    // 0.02 over three equal lines: two lines get 0.01, chosen by id.
    const equal = calculate({
      currency: INR,
      lines: [line('z', '1', '1'), line('y', '1', '1'), line('x', '1', '1')],
      documentDiscount: { kind: 'AMOUNT', value: '0.02' },
    });
    expect(equal.lines.map((l) => l.allocatedDiscount)).toEqual(['0.00', '0.01', '0.01']);
    // 1.00 over 1.00 / 2.00: proportional 0.333… and 0.666… → 0.33 and 0.67 (larger remainder).
    const unequal = calculate({
      currency: INR,
      lines: [line('a', '1', '1'), line('b', '1', '2')],
      documentDiscount: { kind: 'AMOUNT', value: '1.00' },
    });
    expect(unequal.lines.map((l) => l.allocatedDiscount)).toEqual(['0.33', '0.67']);
  });

  it('never uses binary floating point: 0.1 + 0.2 is exactly 0.30', () => {
    const r = calculate({
      currency: INR,
      lines: [line('a', '1', '0.1', { components: [] }), line('b', '1', '0.2', { components: [] })],
    });
    expect(r.totals.total).toBe('0.30');
    expect(0.1 + 0.2).not.toBe(0.3); // what we avoid
  });
});

describe('validation with field paths', () => {
  it('rejects bad numbers, discounts, rates and currency mismatches', () => {
    expect(
      issuesOf({
        currency: INR,
        lines: [
          line('a', '1e3', '10'),
          line('b', '0', '10'),
          line('c', '1', '-5'),
          line('d', '1', '10', { discount: { kind: 'AMOUNT', value: '11' } }),
          line('e', '1', '10', { discount: { kind: 'PERCENT', value: '101' } }),
          line('f', '1', '10', { components: [{ code: 'IGST', rate: '101' }] }),
          line('g', '1', '10', { currency: 'USD' }),
          line('h', '1', '10.1234567'),
          line('a', '1', '1'),
        ],
      }),
    ).toEqual([
      'lines.0.quantity:format',
      'lines.1.quantity:too_small',
      'lines.2.unitPrice:negative',
      'lines.3.discount.value:exceeds_gross',
      'lines.4.discount.value:too_big',
      'lines.4.discount.value:exceeds_gross',
      'lines.5.components.0.rate:too_big',
      'lines.6.currency:currency_mismatch',
      'lines.7.unitPrice:scale',
      'lines.8.id:duplicate',
    ]);
  });

  it('rejects overflow and document discounts above the total', () => {
    expect(issuesOf({ currency: INR, lines: [line('a', '1', '123456789012345')] })).toEqual([
      'lines.0.unitPrice:overflow',
    ]);
    expect(issuesOf({ currency: INR, lines: [line('a', '99999999', '99999999')] })).toEqual([
      'lines.0.unitPrice:overflow',
    ]);
    expect(
      issuesOf({
        currency: INR,
        lines: [line('a', '1', '10')],
        documentDiscount: { kind: 'AMOUNT', value: '10.01' },
      }),
    ).toEqual(['documentDiscount.value:exceeds_total']);
  });

  it('parses only plain decimals', () => {
    for (const bad of ['', '1,000', '+1', '.5', '1.', 'NaN', 'Infinity', '0x10', ' 1'])
      expect(() => parseDecimal(bad), bad).toThrow();
    expect(parseDecimal('007.50')).toEqual({ units: 750n, scale: 2 });
  });
});

describe('determinism (AT-05/08)', () => {
  /** Seeded PRNG so the "random" invoices are the same on every run. */
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
      return s / 2 ** 32;
    };
  }
  const minorSum = (xs: string[]) => xs.reduce((s, x) => s + parseDecimal(x).units, 0n);

  it('gives identical per-line results regardless of line order', () => {
    const lines = [
      line('l1', '3', '333.33', { discount: { kind: 'PERCENT', value: '7.5' } }),
      line('l2', '1', '0.01'),
      line('l3', '2.5', '1999.99', { components: INTER }),
      line('l4', '1', '1000'),
    ];
    const dd = { kind: 'AMOUNT' as const, value: '123.45' };
    const a = calculate({ currency: INR, lines, documentDiscount: dd });
    const b = calculate({ currency: INR, lines: [...lines].reverse(), documentDiscount: dd });
    const byId = (r: typeof a) => Object.fromEntries(r.lines.map((l) => [l.id, l]));
    expect(byId(b)).toEqual(byId(a));
    expect(b.totals).toEqual(a.totals);
    expect(calculate({ currency: INR, lines, documentDiscount: dd })).toEqual(a);
  });

  it('keeps the books balanced on 500 random invoices', () => {
    const rand = rng(20261203);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
    for (let n = 0; n < 500; n++) {
      const currency = pick([INR, JPY, { code: 'USD', minorUnits: 2 }]);
      const lines: CalcLine[] = Array.from({ length: 1 + Math.floor(rand() * 8) }, (_, i) =>
        line(
          `id-${String(Math.floor(rand() * 1000))}-${String(i)}`,
          pick(['1', '2', '0.5', '3.333333', '12']),
          pick(['0', '0.01', '99.99', '1000', '12345.678901']),
          {
            components: pick([INTRA, INTER, [], [{ code: 'IGST', rate: '5' }]]),
            discount: pick([null, { kind: 'PERCENT' as const, value: pick(['5', '12.5', '100']) }]),
          },
        ),
      );
      const subtotal = calculate({ currency, lines });
      const docMax = subtotal.totals.taxable;
      const r = calculate({
        currency,
        lines,
        documentDiscount: pick([
          null,
          { kind: 'PERCENT' as const, value: '3' },
          { kind: 'AMOUNT' as const, value: docMax },
        ]),
      });
      const t = r.totals;
      // Allocations add up to the document discount exactly.
      expect(minorSum(r.lines.map((l) => l.allocatedDiscount))).toBe(
        parseDecimal(t.documentDiscount).units,
      );
      // taxable = gross − line discounts − document discount; total = taxable + tax.
      expect(parseDecimal(t.taxable).units).toBe(
        parseDecimal(t.gross).units -
          parseDecimal(t.lineDiscount).units -
          parseDecimal(t.documentDiscount).units,
      );
      expect(parseDecimal(t.total).units).toBe(
        parseDecimal(t.taxable).units + parseDecimal(t.taxTotal).units,
      );
      expect(minorSum(r.lines.map((l) => l.taxTotal))).toBe(parseDecimal(t.taxTotal).units);
      for (const l of r.lines) {
        expect(minorSum(l.components.map((c) => c.amount))).toBe(parseDecimal(l.taxTotal).units);
        expect(parseDecimal(l.taxable).units >= 0n).toBe(true);
      }
      expect(minorSum(r.taxBreakdown.map((b) => b.amount))).toBe(parseDecimal(t.taxTotal).units);
    }
  });
});
