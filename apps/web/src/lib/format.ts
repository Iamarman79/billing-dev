/**
 * Money is a decimal string end to end (never a float). Intl formats the string
 * exactly (ES2023 "string numeric literal"), so no digits are lost or rounded.
 */
export function formatMoney(amount: string, currency: string): string {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    }).format(amount as Intl.StringNumericLiteral);
  } catch {
    return `${currency} ${amount}`;
  }
}

/** A date-only value (YYYY-MM-DD) shown without any timezone shift. */
export function formatDate(iso: string | null): string {
  if (iso === null) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) return iso;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

/** Today's calendar date in India (business dates follow the company timezone). */
export function todayInIndia(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Indian financial year of a calendar date, e.g. 2026-12-02 → 2026-27. */
export function financialYearOf(isoDate: string): string {
  const year = Number(isoDate.slice(0, 4));
  const y = Number(isoDate.slice(5, 7)) >= 4 ? year : year - 1;
  return `${String(y)}-${String((y + 1) % 100).padStart(2, '0')}`;
}

/** Empty inputs are omitted from requests rather than sent as "". */
export const optional = (value: string): string | undefined =>
  value.trim() === '' ? undefined : value.trim();
