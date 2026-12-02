import { z } from 'zod';

/**
 * Contract primitives (IMP-03; TR-11; BSD-006 §22): UUID strings, ISO dates and UTC
 * timestamps, ISO 4217 currency codes and decimal strings. Money is NEVER a JSON
 * number: binary floating point cannot represent amounts exactly.
 */

export const uuid = z.uuid();

/** Calendar date `YYYY-MM-DD` (invoice dates are dates, not timestamps). */
export const isoDate = z.iso.date();

/** UTC timestamp in ISO 8601 with a `Z` offset. */
export const utcTimestamp = z.iso.datetime({ offset: false });

/** ISO 4217 alphabetic code, upper case (e.g. INR, USD, JPY). */
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, 'Must be a 3-letter ISO 4217 code');

export interface DecimalOptions {
  /** Maximum digits after the decimal point (BSD-006 uses scale 6 for amounts/quantities). */
  readonly scale?: number;
  /** Maximum digits before the decimal point (Decimal(20, 6) → 14). */
  readonly integerDigits?: number;
  readonly allowNegative?: boolean;
  /** Reject zero (e.g. quantities, payment amounts "> 0"). */
  readonly positive?: boolean;
}

/**
 * A base-10 decimal carried as a string, e.g. "10000.00". Rejects exponents, leading
 * '+', thousands separators, NaN/Infinity and anything beyond the column precision.
 * Validation is textual; arithmetic happens in the Decimal billing engine (IMP-12).
 */
export function decimalString(options: DecimalOptions = {}) {
  const scale = options.scale ?? 6;
  const integerDigits = options.integerDigits ?? 14;
  const sign = options.allowNegative === true ? '-?' : '';
  const fraction = scale > 0 ? `(\\.\\d{1,${String(scale)}})?` : '';
  const pattern = new RegExp(`^${sign}(0|[1-9]\\d{0,${String(integerDigits - 1)}})${fraction}$`);
  const base = z
    .string()
    .regex(
      pattern,
      `Must be a decimal string with at most ${String(integerDigits)} integer and ${String(scale)} fractional digits`,
    );
  return options.positive === true
    ? base.refine((v) => /[1-9]/.test(v) && !v.startsWith('-'), 'Must be greater than zero')
    : base;
}

/** An amount with its currency, both as strings. */
export const money = z.strictObject({
  amount: decimalString({ scale: 6 }),
  currency: currencyCode,
});
