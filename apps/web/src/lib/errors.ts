import { ApiRequestError } from './api.js';

/** Plain-language message for any failure; never shows internals (UX-13). */
export function describeError(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === 'VALIDATION_FAILED' && error.fields.length > 0) {
      return error.fields.map((f) => f.message).join(' ');
    }
    return error.message;
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    // Supabase Auth errors are user-facing by design (e.g. "Invalid login credentials").
    return error.message;
  }
  return 'Something went wrong. Please try again.';
}

export function requestIdOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.requestId : undefined;
}

/** Field messages keyed by form field ("body.address.line1" → "address.line1"). */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiRequestError) || error.code !== 'VALIDATION_FAILED') return {};
  const out: Record<string, string> = {};
  for (const f of error.fields) {
    const key = f.path.replace(/^body\.?/, '');
    if (key !== '' && out[key] === undefined) out[key] = f.message;
  }
  return out;
}

/** True when someone else saved the record first (optimistic revision check). */
export const isConflict = (error: unknown): boolean =>
  error instanceof ApiRequestError && error.code === 'REVISION_CONFLICT';
