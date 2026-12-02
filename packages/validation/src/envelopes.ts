import { z } from 'zod';
import { contracts } from './registry.js';

/** Single-resource success envelope: `{data, requestId}` (BSD-006 §23). */
export function dataEnvelope<T extends z.ZodType>(data: T) {
  return z.strictObject({ data, requestId: z.uuid() });
}

/** List envelope: `{data:[], nextCursor, requestId}` (BSD-006 §24). */
export function listEnvelope<T extends z.ZodType>(item: T) {
  return z.strictObject({
    data: z.array(item).max(100),
    /** Opaque; null when there are no more results. */
    nextCursor: z.string().max(512).nullable(),
    requestId: z.uuid(),
  });
}

export const PAGE_LIMIT_DEFAULT = 25;
export const PAGE_LIMIT_MAX = 100;

/**
 * Cursor pagination query (TR-11: default 25, maximum 100). Query values arrive as
 * strings; `limit` must be plain digits (no "1e2", no negatives).
 */
export const ListQuery = z
  .strictObject({
    limit: z
      .string()
      .regex(/^\d{1,3}$/, 'Must be a whole number')
      .transform(Number)
      .pipe(z.int().min(1).max(PAGE_LIMIT_MAX))
      .optional()
      .transform((v) => v ?? PAGE_LIMIT_DEFAULT),
    cursor: z.string().min(1).max(512).optional(),
  })
  .register(contracts, { id: 'ListQuery', description: 'Cursor pagination parameters.' });

/** Optimistic-concurrency body for state transitions (`{expectedRevision}`; SRS §14). */
export const RevisionAction = z
  .strictObject({ expectedRevision: z.int().min(1) })
  .register(contracts, { id: 'RevisionAction' });

/** `Idempotency-Key` header value for financial mutations: an opaque UUID (TR-11). */
export const IdempotencyKey = z.uuid();
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

export type ListQueryDto = z.output<typeof ListQuery>;
