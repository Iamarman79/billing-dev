import type { FieldErrorDto } from '@billing/validation';
import type { z } from 'zod';
import { ApiError } from './api-error.js';

export type RequestPart = 'body' | 'query' | 'params' | 'headers';

/** Zod issues → safe field errors. Messages are Zod's generic texts (no input echo). */
export function toFieldErrors(
  part: RequestPart,
  issues: readonly z.core.$ZodIssue[],
): FieldErrorDto[] {
  const fields: FieldErrorDto[] = [];
  for (const issue of issues.slice(0, 100)) {
    const base = [part, ...issue.path.map(String)].join('.');
    if (issue.code === 'unrecognized_keys') {
      // One entry per unknown key, so the client can point at each.
      for (const key of issue.keys.slice(0, 20)) {
        fields.push({
          path: `${base}.${key}`.slice(0, 200),
          code: 'unrecognized_key',
          message: 'Unknown field',
        });
      }
      continue;
    }
    fields.push({
      path: base.slice(0, 200),
      code: issue.code,
      message: issue.message.slice(0, 300),
    });
  }
  return fields;
}

/**
 * Validates one part of a request. Shape/field problems are 422 VALIDATION_FAILED with
 * field paths (TR-11, SRS §15); headers and parameters that make the request unusable
 * are 400 MALFORMED_REQUEST.
 */
export function parseRequest<S extends z.ZodType>(
  schema: S,
  part: RequestPart,
  value: unknown,
): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const fields = toFieldErrors(part, result.error.issues);
  if (part === 'headers' || part === 'params') {
    throw new ApiError('MALFORMED_REQUEST', { fields });
  }
  throw new ApiError('VALIDATION_FAILED', { fields });
}
