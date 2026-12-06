import {
  type Dec,
  DecimalFormatError,
  ZERO,
  add,
  cmp,
  fitsIntegerDigits,
  fitsScale,
  fromMinor,
  mul,
  parseDecimal,
  percent,
  roundHalfUp,
  sub,
  toFixed,
  toMinor,
} from './decimal.js';

/**
 * Authoritative invoice calculation (IMP-12; SRS-005 §07 proposed policy, pending finance
 * approval; TRD-002 TR-05). Pure and deterministic: the same input always gives the same
 * output, independent of line order (ties break on the stable line id).
 *
 * 1. Line gross = quantity × unit price.
 * 2. Line discount (percent of gross, or an amount); a discount above gross is rejected.
 * 3. Gross and line discount are rounded half-up to currency minor units; the document
 *    discount is allocated across lines in proportion to their post-line-discount
 *    amounts; leftover minor units go by largest remainder, ties by line id.
 * 4. Taxable = rounded gross − line discount − allocated document discount.
 * 5. Each approved tax component = taxable × rate, rounded half-up per component.
 * 6. Totals: taxable + tax + rounding (no rounding adjustment configured yet).
 * Exclusive prices only; no inclusive pricing or compound taxes until approved.
 */
export const CALCULATION_VERSION = 'billing-engine/1';
export const ROUNDING_POLICY = 'HALF_UP_COMPONENT';

export type DiscountKind = 'PERCENT' | 'AMOUNT';

export interface CalcComponent {
  readonly code: string;
  /** Percentage points as a decimal string, e.g. "9" or "2.5". */
  readonly rate: string;
  /** Passed through to the result (e.g. the approved component's id). */
  readonly ref?: string;
}

export interface CalcLine {
  /** Stable id: the deterministic tie-break for discount allocation. */
  readonly id: string;
  readonly quantity: string;
  readonly unitPrice: string;
  /** If given, must equal the invoice currency (SR-05.4 "reject mismatched currencies"). */
  readonly currency?: string;
  readonly discount?: { readonly kind: DiscountKind; readonly value: string } | null;
  readonly components: readonly CalcComponent[];
}

export interface CalcInput {
  readonly currency: { readonly code: string; readonly minorUnits: number };
  readonly lines: readonly CalcLine[];
  readonly documentDiscount?: { readonly kind: DiscountKind; readonly value: string } | null;
}

export interface CalcIssue {
  /** Field path relative to the request body, e.g. `lines.2.quantity`. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export class CalculationError extends Error {
  override readonly name = 'CalculationError';
  constructor(readonly issues: readonly CalcIssue[]) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
  }
}

export interface LineResult {
  readonly id: string;
  readonly gross: string;
  readonly lineDiscount: string;
  readonly allocatedDiscount: string;
  readonly taxable: string;
  readonly taxTotal: string;
  readonly lineTotal: string;
  readonly components: readonly {
    readonly code: string;
    readonly rate: string;
    readonly taxableBase: string;
    readonly amount: string;
    readonly ref?: string;
  }[];
}

export interface CalcResult {
  readonly calculationVersion: string;
  readonly roundingPolicy: string;
  readonly currency: string;
  readonly lines: readonly LineResult[];
  readonly totals: {
    readonly gross: string;
    readonly lineDiscount: string;
    readonly documentDiscount: string;
    readonly taxable: string;
    readonly taxTotal: string;
    readonly rounding: string;
    readonly total: string;
  };
  /** Tax summed by component code and rate, in first-seen order. */
  readonly taxBreakdown: readonly {
    readonly code: string;
    readonly rate: string;
    readonly amount: string;
  }[];
}

const RATE_MAX = parseDecimal('100');

export function calculate(input: CalcInput): CalcResult {
  const issues: CalcIssue[] = [];
  const minor = input.currency.minorUnits;
  if (!Number.isInteger(minor) || minor < 0 || minor > 6) {
    throw new CalculationError([
      { path: 'currency', code: 'invalid', message: 'Unsupported currency precision' },
    ]);
  }

  const parse = (
    path: string,
    text: string,
    opts: Parameters<typeof parseDecimal>[1] = {},
  ): Dec | null => {
    try {
      return parseDecimal(text, opts);
    } catch (error) {
      if (error instanceof DecimalFormatError) {
        issues.push({ path, code: error.code, message: error.message });
        return null;
      }
      throw error;
    }
  };

  const ids = new Set<string>();
  interface Work {
    id: string;
    index: number;
    gross: Dec;
    lineDiscount: Dec;
    post: bigint; // minor units after the line discount
    components: { code: string; rate: Dec; rateText: string; ref?: string }[];
  }
  const work: Work[] = [];

  input.lines.forEach((line, i) => {
    const p = `lines.${String(i)}`;
    if (ids.has(line.id))
      issues.push({ path: `${p}.id`, code: 'duplicate', message: 'Line ids must be unique' });
    ids.add(line.id);
    if (line.currency !== undefined && line.currency !== input.currency.code) {
      issues.push({
        path: `${p}.currency`,
        code: 'currency_mismatch',
        message: `This line is in ${line.currency}; the invoice is in ${input.currency.code}`,
      });
    }
    const qty = parse(`${p}.quantity`, line.quantity);
    const price = parse(`${p}.unitPrice`, line.unitPrice);
    if (qty !== null && cmp(qty, ZERO) <= 0)
      issues.push({
        path: `${p}.quantity`,
        code: 'too_small',
        message: 'Quantity must be more than 0',
      });
    const components: Work['components'] = [];
    const codes = new Set<string>();
    line.components.forEach((c, k) => {
      const rate = parse(`${p}.components.${String(k)}.rate`, c.rate);
      if (codes.has(c.code))
        issues.push({
          path: `${p}.components.${String(k)}.code`,
          code: 'duplicate',
          message: 'Repeated tax component',
        });
      codes.add(c.code);
      if (rate !== null && cmp(rate, RATE_MAX) > 0)
        issues.push({
          path: `${p}.components.${String(k)}.rate`,
          code: 'too_big',
          message: 'A rate cannot exceed 100%',
        });
      if (rate !== null)
        components.push({
          code: c.code,
          rate,
          rateText: c.rate,
          ...(c.ref === undefined ? {} : { ref: c.ref }),
        });
    });
    if (qty === null || price === null) return;

    const gross = mul(qty, price);
    let discount: Dec = ZERO;
    if (line.discount !== undefined && line.discount !== null) {
      const v = parse(`${p}.discount.value`, line.discount.value);
      if (v !== null) {
        if (line.discount.kind === 'PERCENT') {
          if (cmp(v, RATE_MAX) > 0)
            issues.push({
              path: `${p}.discount.value`,
              code: 'too_big',
              message: 'A percentage cannot exceed 100',
            });
          discount = percent(mul(gross, v));
        } else {
          if (!fitsScale(v, minor))
            issues.push({
              path: `${p}.discount.value`,
              code: 'scale',
              message: `${input.currency.code} amounts have at most ${String(minor)} decimal places`,
            });
          discount = v;
        }
        if (cmp(discount, gross) > 0)
          issues.push({
            path: `${p}.discount.value`,
            code: 'exceeds_gross',
            message: 'The discount is more than the line amount',
          });
      }
    }
    const grossR = roundHalfUp(gross, minor);
    const discR = roundHalfUp(discount, minor);
    if (!fitsIntegerDigits(grossR))
      issues.push({
        path: `${p}.unitPrice`,
        code: 'overflow',
        message: 'The line amount is too large',
      });
    work.push({
      id: line.id,
      index: i,
      gross: grossR,
      lineDiscount: discR,
      post: toMinor(sub(grossR, discR), minor),
      components,
    });
  });
  if (issues.length > 0) throw new CalculationError(issues);

  // Document discount, in minor units.
  const eligibleTotal = work.reduce((s, w) => s + (w.post > 0n ? w.post : 0n), 0n);
  let docDiscount = 0n;
  const dd = input.documentDiscount;
  if (dd !== undefined && dd !== null) {
    const v = parse('documentDiscount.value', dd.value);
    if (v !== null) {
      if (dd.kind === 'PERCENT') {
        if (cmp(v, RATE_MAX) > 0)
          issues.push({
            path: 'documentDiscount.value',
            code: 'too_big',
            message: 'A percentage cannot exceed 100',
          });
        docDiscount = toMinor(percent(mul(fromMinor(eligibleTotal, minor), v)), minor);
      } else {
        if (!fitsScale(v, minor))
          issues.push({
            path: 'documentDiscount.value',
            code: 'scale',
            message: `${input.currency.code} amounts have at most ${String(minor)} decimal places`,
          });
        docDiscount = toMinor(v, minor);
      }
      if (docDiscount > eligibleTotal)
        issues.push({
          path: 'documentDiscount.value',
          code: 'exceeds_total',
          message: 'The discount is more than the invoice amount',
        });
    }
  }
  if (issues.length > 0) throw new CalculationError(issues);

  // Proportional allocation, largest remainder, stable id tie-break.
  const allocation = new Map<string, bigint>();
  if (docDiscount > 0n) {
    const shares = work
      .filter((w) => w.post > 0n)
      .map((w) => ({
        id: w.id,
        base: (docDiscount * w.post) / eligibleTotal,
        rem: (docDiscount * w.post) % eligibleTotal,
      }));
    let left = docDiscount - shares.reduce((s, x) => s + x.base, 0n);
    shares.sort((a, b) =>
      a.rem === b.rem ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.rem > b.rem ? -1 : 1,
    );
    for (const s of shares) {
      allocation.set(s.id, s.base + (left > 0n ? 1n : 0n));
      if (left > 0n) left -= 1n;
    }
  }

  const fmt = (d: Dec) => toFixed(d, minor);
  const breakdown = new Map<string, { code: string; rate: string; amount: Dec }>();
  let totGross: Dec = ZERO;
  let totLineDisc: Dec = ZERO;
  let totTaxable: Dec = ZERO;
  let totTax: Dec = ZERO;

  const lines: LineResult[] = work
    .sort((a, b) => a.index - b.index)
    .map((w) => {
      const allocated = fromMinor(allocation.get(w.id) ?? 0n, minor);
      const taxable = sub(fromMinor(w.post, minor), allocated);
      let tax: Dec = ZERO;
      const components = w.components.map((c) => {
        const amount = roundHalfUp(percent(mul(taxable, c.rate)), minor);
        tax = add(tax, amount);
        const key = `${c.code}@${toFixed(c.rate, 6)}`;
        const prev = breakdown.get(key);
        breakdown.set(key, {
          code: c.code,
          rate: c.rateText,
          amount: add(prev?.amount ?? ZERO, amount),
        });
        return {
          code: c.code,
          rate: c.rateText,
          taxableBase: fmt(taxable),
          amount: fmt(amount),
          ...(c.ref === undefined ? {} : { ref: c.ref }),
        };
      });
      totGross = add(totGross, w.gross);
      totLineDisc = add(totLineDisc, w.lineDiscount);
      totTaxable = add(totTaxable, taxable);
      totTax = add(totTax, tax);
      return {
        id: w.id,
        gross: fmt(w.gross),
        lineDiscount: fmt(w.lineDiscount),
        allocatedDiscount: fmt(allocated),
        taxable: fmt(taxable),
        taxTotal: fmt(tax),
        lineTotal: fmt(add(taxable, tax)),
        components,
      };
    });

  const total = add(totTaxable, totTax);
  if (!fitsIntegerDigits(totGross) || !fitsIntegerDigits(total)) {
    throw new CalculationError([
      { path: 'lines', code: 'overflow', message: 'The invoice total is too large' },
    ]);
  }
  return {
    calculationVersion: CALCULATION_VERSION,
    roundingPolicy: ROUNDING_POLICY,
    currency: input.currency.code,
    lines,
    totals: {
      gross: fmt(totGross),
      lineDiscount: fmt(totLineDisc),
      documentDiscount: fmt(fromMinor(docDiscount, minor)),
      taxable: fmt(totTaxable),
      taxTotal: fmt(totTax),
      rounding: fmt(ZERO),
      total: fmt(total),
    },
    taxBreakdown: [...breakdown.values()].map((b) => ({
      code: b.code,
      rate: b.rate,
      amount: fmt(b.amount),
    })),
  };
}

/**
 * Converts an amount with an approved rate (to-currency units per one from-currency
 * unit, NUMERIC(24,12)), rounded half-up to the target currency's minor units.
 */
export function convert(amount: string, rate: string, targetMinorUnits: number): string {
  const a = parseDecimal(amount, { maxScale: 6 });
  const r = parseDecimal(rate, { maxScale: 12, maxIntegerDigits: 12 });
  if (cmp(r, ZERO) <= 0)
    throw new CalculationError([
      { path: 'rate', code: 'too_small', message: 'Rate must be positive' },
    ]);
  return toFixed(roundHalfUp(mul(a, r), targetMinorUnits), targetMinorUnits);
}
