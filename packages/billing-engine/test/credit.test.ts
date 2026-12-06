import { describe, expect, it } from 'vitest';
import {
  type CreditableLine,
  creditLine,
  parseDecimal,
  prorate,
  remainingOf,
  toFixed,
} from '../src/index.js';

/** IMP-26 credit arithmetic (SR-12.1; AT-14). Synthetic figures. */
const line = (over: Partial<CreditableLine> = {}): CreditableLine => ({
  quantity: '3',
  taxable: '10000.00',
  taxes: [
    { id: 'cgst', amount: '900.00' },
    { id: 'sgst', amount: '900.00' },
  ],
  creditedQuantity: '0',
  creditedTaxable: '0',
  creditedTaxes: {},
  ...over,
});
const ok = (r: ReturnType<typeof creditLine>) => {
  if (!r.ok) throw new Error(r.problem.message);
  return r.value;
};

describe('prorate', () => {
  it('multiplies then divides once, half-up', () => {
    const p = (a: string, b: string, c: string, s = 2) =>
      toFixed(prorate(parseDecimal(a), parseDecimal(b), parseDecimal(c), s), s);
    expect(p('10000', '1', '3')).toBe('3333.33');
    expect(p('10000', '2', '3')).toBe('6666.67');
    expect(p('900', '0.5', '1')).toBe('450.00');
    expect(p('0.05', '1', '2')).toBe('0.03'); // 0.025 → half-up
    expect(() => p('1', '1', '0')).toThrow(RangeError);
  });
});

describe('creditLine', () => {
  it('credits a value with pro-rata tax', () => {
    expect(ok(creditLine(line(), { taxable: '5000' }, 2))).toEqual({
      quantity: null,
      taxable: '5000.00',
      taxTotal: '900.00',
      total: '5900.00',
      taxes: [
        { id: 'cgst', amount: '450.00' },
        { id: 'sgst', amount: '450.00' },
      ],
    });
  });

  it('credits by quantity and closes the line exactly after several credits', () => {
    const first = ok(creditLine(line(), { quantity: '1' }, 2));
    expect(first).toMatchObject({
      taxable: '3333.33',
      taxes: [{ amount: '300.00' }, { amount: '300.00' }],
    });
    const second = ok(
      creditLine(
        line({
          creditedQuantity: '1',
          creditedTaxable: first.taxable,
          creditedTaxes: { cgst: '300.00', sgst: '300.00' },
        }),
        { quantity: '2' },
        2,
      ),
    );
    // The last credit takes exactly what remains: 10000 − 3333.33, 900 − 300.
    expect(second).toMatchObject({ taxable: '6666.67', taxTotal: '1200.00', total: '7866.67' });
  });

  it('never credits more than remains (AT-14)', () => {
    const credited = line({
      creditedQuantity: '2',
      creditedTaxable: '6666.67',
      creditedTaxes: { cgst: '600.00', sgst: '600.00' },
    });
    expect(creditLine(credited, { quantity: '2' }, 2)).toMatchObject({
      ok: false,
      problem: { code: 'exceeds_quantity', remaining: '1.000000' },
    });
    expect(creditLine(credited, { taxable: '3333.34' }, 2)).toMatchObject({
      ok: false,
      problem: { code: 'exceeds_value', remaining: '3333.33' },
    });
    expect(ok(creditLine(credited, { taxable: '3333.33' }, 2))).toMatchObject({
      taxTotal: '600.00',
    });
    expect(remainingOf(credited, 2)).toEqual({
      quantity: '1.000000',
      taxable: '3333.33',
      taxes: [
        { id: 'cgst', amount: '300.00' },
        { id: 'sgst', amount: '300.00' },
      ],
    });
  });

  it('refuses zero, extra decimals and quantity on a value-only line', () => {
    expect(creditLine(line(), { taxable: '0' }, 2)).toMatchObject({
      ok: false,
      problem: { code: 'zero' },
    });
    expect(creditLine(line(), { taxable: '1.005' }, 2)).toMatchObject({
      ok: false,
      problem: { code: 'scale' },
    });
    expect(creditLine(line({ quantity: null }), { quantity: '1' }, 2)).toMatchObject({
      ok: false,
      problem: { code: 'no_quantity' },
    });
  });

  it('handles a zero-rated line (no tax) and a zero-decimal currency', () => {
    expect(ok(creditLine(line({ taxes: [] }), { taxable: '100' }, 2))).toMatchObject({
      taxTotal: '0.00',
      total: '100.00',
    });
    expect(
      ok(
        creditLine(
          line({ taxable: '1000', taxes: [{ id: 't', amount: '180' }] }),
          { quantity: '1' },
          0,
        ),
      ),
    ).toMatchObject({
      taxable: '333',
      taxes: [{ id: 't', amount: '60' }],
    });
  });
});
