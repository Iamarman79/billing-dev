import { z } from 'zod';
import { contracts } from './registry.js';

/**
 * Stable API error codes and their HTTP statuses (SRS-005 §15; BSD-006 §24; TR-11).
 * Codes are part of the public contract: never rename one; add new codes instead.
 */
export const ERROR_CATALOG = {
  MALFORMED_REQUEST: { status: 400, message: 'The request could not be read.' },
  AUTH_REQUIRED: { status: 401, message: 'Authentication is required.' },
  FORBIDDEN: { status: 403, message: 'You do not have permission to perform this action.' },
  // IMP-06 (D03 #5, #9): the client must complete MFA / re-enter credentials, then retry.
  MFA_REQUIRED: { status: 403, message: 'Two-step verification is required for your role.' },
  REAUTHENTICATION_REQUIRED: {
    status: 403,
    message: 'Please confirm your identity again to continue.',
  },
  NOT_FOUND: { status: 404, message: 'Resource not found.' },
  REVISION_CONFLICT: { status: 409, message: 'The record was changed by someone else.' },
  ALLOCATION_CONFLICT: { status: 409, message: 'The balance changed; review and try again.' },
  // IMP-06 (SR-01.3): at least one active administrator must remain.
  LAST_ADMIN_PROTECTED: {
    status: 409,
    message: 'At least one active administrator must remain.',
  },
  // IMP-06: invitation expired, revoked, already used or not for this account.
  INVITATION_UNAVAILABLE: { status: 409, message: 'This invitation is no longer valid.' },
  IDEMPOTENCY_MISMATCH: {
    status: 409,
    message: 'This idempotency key was already used with a different request.',
  },
  VALIDATION_FAILED: { status: 422, message: 'Some fields are invalid.' },
  RATE_LIMITED: { status: 429, message: 'Too many requests. Try again later.' },
  INTERNAL_ERROR: { status: 500, message: 'An unexpected error occurred.' },
  UNAVAILABLE: { status: 503, message: 'The service is temporarily unavailable.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERROR_CATALOG;
export const ERROR_CODES = Object.keys(ERROR_CATALOG) as ErrorCode[];

/** One field problem: `path` is dot-separated from the request part, e.g. `body.items.0.quantity`. */
export const FieldError = z
  .strictObject({
    path: z.string().max(200),
    code: z.string().max(64),
    message: z.string().max(300),
  })
  .register(contracts, { id: 'FieldError', description: 'A single invalid field.' });

export const ErrorBody = z
  .strictObject({
    code: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
    message: z.string().max(300),
    fields: z.array(FieldError).max(100),
    /** REVISION_CONFLICT only: the revision the client should reload (BSD-006 §24). */
    latestRevision: z.int().min(1).optional(),
  })
  .register(contracts, { id: 'ErrorBody' });

/**
 * Error envelope (SRS §15): `{error:{code,message,fields:[]},requestId}`. Never
 * contains stack traces, SQL, secrets or protected record data.
 */
export const ErrorEnvelope = z
  .strictObject({ error: ErrorBody, requestId: z.uuid() })
  .register(contracts, { id: 'ErrorEnvelope', description: 'Every non-2xx API response.' });

export type FieldErrorDto = z.infer<typeof FieldError>;
export type ErrorEnvelopeDto = z.infer<typeof ErrorEnvelope>;
