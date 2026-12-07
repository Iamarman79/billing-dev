/**
 * Recurrence dates (IMP-31; SRS-005 SR-13; BSD-006 recurring_invoices). Pure date
 * arithmetic on ISO calendar dates (YYYY-MM-DD), never on instants, so time zones and
 * daylight saving cannot shift a business date.
 *
 * Month-end rule (proposed default, SRS-005 §12): a month/year schedule keeps its anchor
 * day; in a shorter month it falls on the last valid day, and returns to the anchor
 * afterwards (31 Jan → 28/29 Feb → 31 Mar).
 */
export const RECURRENCE_UNITS = ['DAY', 'WEEK', 'MONTH', 'YEAR'] as const;
export type RecurrenceUnit = (typeof RECURRENCE_UNITS)[number];

export interface Cadence {
  readonly unit: RecurrenceUnit;
  /** Positive number of units between occurrences. */
  readonly count: number;
  /** Day of month 1–31 for MONTH/YEAR (defaults to the start date's day). */
  readonly anchorDay?: number | null;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(date: string): [number, number, number] {
  const m = ISO.exec(date);
  if (m === null) throw new RangeError(`not an ISO date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const iso = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

function addMonths(date: string, months: number, anchor: number): string {
  const [y, m] = parts(date);
  const index = y * 12 + (m - 1) + months;
  const ny = Math.floor(index / 12);
  const nm = (index % 12) + 1;
  return iso(ny, nm, Math.min(anchor, daysInMonth(ny, nm)));
}

function check(c: Cadence): void {
  if (!Number.isInteger(c.count) || c.count < 1 || c.count > 366)
    throw new RangeError('interval must be a whole number from 1 to 366');
  if (
    c.anchorDay !== undefined &&
    c.anchorDay !== null &&
    (!Number.isInteger(c.anchorDay) || c.anchorDay < 1 || c.anchorDay > 31)
  )
    throw new RangeError('anchor day must be 1–31');
}

/** The occurrence after `date` (which must itself be an occurrence of the schedule). */
export function nextOccurrence(date: string, c: Cadence): string {
  check(c);
  const anchor = c.anchorDay ?? parts(date)[2];
  switch (c.unit) {
    case 'DAY':
      return addDays(date, c.count);
    case 'WEEK':
      return addDays(date, 7 * c.count);
    case 'MONTH':
      return addMonths(date, c.count, anchor);
    case 'YEAR':
      return addMonths(date, 12 * c.count, anchor);
  }
}

/** The first occurrence: the start date, moved onto the anchor day (clamped) for MONTH/YEAR. */
export function firstOccurrence(start: string, c: Cadence): string {
  check(c);
  if (c.unit === 'DAY' || c.unit === 'WEEK' || c.anchorDay === undefined || c.anchorDay === null)
    return start;
  const [y, m, d] = parts(start);
  const onAnchor = iso(y, m, Math.min(c.anchorDay, daysInMonth(y, m)));
  return onAnchor >= iso(y, m, d) ? onAnchor : addMonths(start, 1, c.anchorDay);
}

/** First occurrence on or after `date`, walking from `from` (an occurrence). */
export function occurrenceOnOrAfter(
  from: string,
  date: string,
  c: Cadence,
  limit = 10_000,
): string {
  let at = from;
  for (let i = 0; at < date; i += 1) {
    if (i >= limit) throw new RangeError('too many occurrences to walk');
    at = nextOccurrence(at, c);
  }
  return at;
}

/** The next `n` occurrences starting at `from` (inclusive), for previews. */
export function upcoming(from: string, c: Cadence, n: number): string[] {
  const out: string[] = [];
  let at = from;
  for (let i = 0; i < n; i += 1) {
    out.push(at);
    at = nextOccurrence(at, c);
  }
  return out;
}
