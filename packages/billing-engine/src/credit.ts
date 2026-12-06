import {
  type Dec,
  ZERO,
  add,
  cmp,
  isZero,
  parseDecimal,
  prorate,
  roundHalfUp,
  sub,
  toFixed,
} from './decimal.js';

/**
 * Credit-note line arithmetic (IMP-26; SRS-005 SR-12.1; BSD-006 TX-03).
 *
 * A credit reduces one issued line by a taxable value, either given directly ("value
 * credit") or derived from a quantity (`taxable × qty ÷ original qty`). Each original tax
 * component is credited pro rata (`original tax × credit taxable ÷ original taxable`).
 * When the credit takes the line's last remaining taxable value, every component takes
 * exactly what remains, so a line credited in several steps closes at zero with no
 * rounding residue.
 *
 * PENDING FINANCE DECISION (D01): rounding is half-up to the currency's minor units, per
 * component, the same policy as invoices.
 */
export const CREDIT_CALC_VERSION = 'credit-1';

export interface CreditableLine {
  /** Original line values (frozen at issue). */
  quantity: string | null;
  taxable: string;
  taxes: readonly { id: string; amount: string }[];
  /** Already credited by issued and reserved credit notes. */
  creditedQuantity: string;
  creditedTaxable: string;
  creditedTaxes: Readonly<Record<string, string>>;
}

export type CreditRequest = { quantity: string } | { taxable: string };

export interface CreditLineResult {
  quantity: string | null;
  taxable: string;
  taxTotal: string;
  total: string;
  taxes: { id: string; amount: string }[];
}

export type CreditProblem =
  | { code: 'zero'; message: string }
  | { code: 'exceeds_quantity'; message: string; remaining: string }
  | { code: 'exceeds_value'; message: string; remaining: string }
  | { code: 'no_quantity'; message: string }
  | { code: 'scale'; message: string };

const d = (s: string): Dec => parseDecimal(s, { maxScale: 6 });

/** Remaining creditable quantity, taxable value and tax per component. */
export function remainingOf(line: CreditableLine, minor: number) {
  const quantity = line.quantity === null ? null : sub(d(line.quantity), d(line.creditedQuantity));
  const taxable = sub(d(line.taxable), d(line.creditedTaxable));
  const taxes = line.taxes.map((t) => ({
    id: t.id,
    amount: sub(d(t.amount), d(line.creditedTaxes[t.id] ?? '0')),
  }));
  return {
    quantity: quantity === null ? null : toFixed(quantity, 6),
    taxable: toFixed(taxable, minor),
    taxes: taxes.map((t) => ({ id: t.id, amount: toFixed(t.amount, minor) })),
  };
}

export function creditLine(
  line: CreditableLine,
  request: CreditRequest,
  minor: number,
): { ok: true; value: CreditLineResult } | { ok: false; problem: CreditProblem } {
  const origTaxable = d(line.taxable);
  const remTaxable = sub(origTaxable, d(line.creditedTaxable));
  let quantity: Dec | null = null;
  let taxable: Dec;
  if ('quantity' in request) {
    if (line.quantity === null)
      return {
        ok: false,
        problem: { code: 'no_quantity', message: 'This line has no quantity: credit a value' },
      };
    quantity = d(request.quantity);
    const remQty = sub(d(line.quantity), d(line.creditedQuantity));
    if (isZero(quantity))
      return { ok: false, problem: { code: 'zero', message: 'Enter a quantity above zero' } };
    if (cmp(quantity, remQty) > 0)
      return {
        ok: false,
        problem: {
          code: 'exceeds_quantity',
          message: `Only ${toFixed(remQty, 6).replace(/\.?0+$/, '')} can still be credited`,
          remaining: toFixed(remQty, 6),
        },
      };
    taxable =
      cmp(quantity, remQty) === 0
        ? remTaxable
        : prorate(origTaxable, quantity, d(line.quantity), minor);
    if (cmp(taxable, remTaxable) > 0) taxable = remTaxable;
  } else {
    taxable = d(request.taxable);
    if (cmp(roundHalfUp(taxable, minor), taxable) !== 0)
      return {
        ok: false,
        problem: { code: 'scale', message: `At most ${String(minor)} decimal places` },
      };
    if (isZero(taxable))
      return { ok: false, problem: { code: 'zero', message: 'Enter a value above zero' } };
    if (cmp(taxable, remTaxable) > 0)
      return {
        ok: false,
        problem: {
          code: 'exceeds_value',
          message: `Only ${toFixed(remTaxable, minor)} can still be credited on this line`,
          remaining: toFixed(remTaxable, minor),
        },
      };
  }
  const closes = cmp(taxable, remTaxable) === 0;
  let taxTotal = ZERO;
  const taxes = line.taxes.map((t) => {
    const remaining = sub(d(t.amount), d(line.creditedTaxes[t.id] ?? '0'));
    let amount = closes
      ? remaining
      : isZero(origTaxable)
        ? ZERO
        : prorate(d(t.amount), taxable, origTaxable, minor);
    if (cmp(amount, remaining) > 0) amount = remaining;
    taxTotal = add(taxTotal, amount);
    return { id: t.id, amount: toFixed(amount, minor) };
  });
  return {
    ok: true,
    value: {
      quantity: quantity === null ? null : toFixed(quantity, 6),
      taxable: toFixed(taxable, minor),
      taxTotal: toFixed(taxTotal, minor),
      total: toFixed(add(taxable, taxTotal), minor),
      taxes,
    },
  };
}
