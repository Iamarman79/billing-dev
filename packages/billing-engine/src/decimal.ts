/**
 * Exact decimal arithmetic on BigInt (IMP-12; SR-05.4 "exact decimal arithmetic ... no
 * binary-float drift"). A value is `units × 10^-scale`. JavaScript numbers are never used
 * for amounts: inputs and outputs are decimal strings.
 */
export interface Dec {
  readonly units: bigint;
  readonly scale: number;
}

export class DecimalFormatError extends Error {
  override readonly name = 'DecimalFormatError';
  constructor(
    readonly code: 'format' | 'scale' | 'overflow' | 'negative',
    message: string,
  ) {
    super(message);
  }
}

const TEN = 10n;
const pow10 = (n: number): bigint => TEN ** BigInt(n);

export const ZERO: Dec = { units: 0n, scale: 0 };

/**
 * Parses a plain decimal string. Rejects exponent notation, `+`, thousands separators,
 * more fractional digits than `maxScale` and more integer digits than `maxIntegerDigits`
 * (SRS §05: "reject negatives, exponent notation and overflow").
 */
export function parseDecimal(
  text: string,
  options: { maxScale?: number; maxIntegerDigits?: number; allowNegative?: boolean } = {},
): Dec {
  const maxScale = options.maxScale ?? 6;
  const maxInt = options.maxIntegerDigits ?? 14;
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text);
  if (m === null)
    throw new DecimalFormatError('format', 'Enter a plain number like 1500 or 1500.50');
  const [, sign, intPart = '', frac = ''] = m;
  if (sign !== undefined && options.allowNegative !== true)
    throw new DecimalFormatError('negative', 'Must not be negative');
  if (frac.length > maxScale)
    throw new DecimalFormatError('scale', `At most ${String(maxScale)} decimal places`);
  const intDigits = intPart.replace(/^0+(?=\d)/, '');
  if (intDigits.length > maxInt)
    throw new DecimalFormatError(
      'overflow',
      `At most ${String(maxInt)} digits before the decimal point`,
    );
  const units = BigInt(intDigits + frac) * (sign === undefined ? 1n : -1n);
  return { units, scale: frac.length };
}

export function fromInt(n: bigint): Dec {
  return { units: n, scale: 0 };
}

function align(a: Dec, b: Dec): [bigint, bigint, number] {
  const scale = Math.max(a.scale, b.scale);
  return [a.units * pow10(scale - a.scale), b.units * pow10(scale - b.scale), scale];
}

export function add(a: Dec, b: Dec): Dec {
  const [x, y, scale] = align(a, b);
  return { units: x + y, scale };
}

export function sub(a: Dec, b: Dec): Dec {
  const [x, y, scale] = align(a, b);
  return { units: x - y, scale };
}

export function mul(a: Dec, b: Dec): Dec {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

/** Exact division by 100 (percentages): only the scale changes. */
export function percent(a: Dec): Dec {
  return { units: a.units, scale: a.scale + 2 };
}

export function cmp(a: Dec, b: Dec): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export const isZero = (a: Dec): boolean => a.units === 0n;

/** Round half away from zero ("half-up" for the non-negative amounts used here). */
export function roundHalfUp(a: Dec, scale: number): Dec {
  if (a.scale <= scale) return { units: a.units * pow10(scale - a.scale), scale };
  const divisor = pow10(a.scale - scale);
  const negative = a.units < 0n;
  const abs = negative ? -a.units : a.units;
  let q = abs / divisor;
  if ((abs % divisor) * 2n >= divisor) q += 1n;
  return { units: negative ? -q : q, scale };
}

/** True if the value needs no more than `scale` fractional digits. */
export function fitsScale(a: Dec, scale: number): boolean {
  return cmp(roundHalfUp(a, scale), a) === 0;
}

/** Fixed-point string with exactly `scale` fractional digits (scale must not lose digits). */
export function toFixed(a: Dec, scale: number): string {
  const r = roundHalfUp(a, scale);
  const negative = r.units < 0n;
  const digits = (negative ? -r.units : r.units).toString().padStart(scale + 1, '0');
  const body = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return negative ? `-${body}` : body;
}

/** Integer number of minor units (e.g. paise) for a value already at `scale`. */
export function toMinor(a: Dec, scale: number): bigint {
  return roundHalfUp(a, scale).units;
}

export function fromMinor(units: bigint, scale: number): Dec {
  return { units, scale };
}

/** Absolute value has fewer than `maxIntegerDigits` integer digits (fits NUMERIC(20,6)). */
export function fitsIntegerDigits(a: Dec, maxIntegerDigits = 14): boolean {
  const abs = a.units < 0n ? -a.units : a.units;
  return abs < pow10(maxIntegerDigits + a.scale);
}

/**
 * `amount × part ÷ whole`, rounded half-up to `scale` (non-negative inputs, whole > 0).
 * Exact: one division at the end, on integers.
 */
export function prorate(amount: Dec, part: Dec, whole: Dec, scale: number): Dec {
  if (whole.units <= 0n) throw new RangeError('prorate: whole must be positive');
  if (amount.units < 0n || part.units < 0n) throw new RangeError('prorate: negative input');
  const x = mul(amount, part);
  const num = x.units * pow10(scale + whole.scale);
  const den = whole.units * pow10(x.scale);
  let q = num / den;
  if ((num % den) * 2n >= den) q += 1n;
  return { units: q, scale };
}
