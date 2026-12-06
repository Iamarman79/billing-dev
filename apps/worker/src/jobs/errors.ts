/**
 * How a job attempt failed (IMP-18; BSD-006 §16). Handlers throw one of these; anything
 * else is treated as retryable with a generic code.
 */
export class JobError extends Error {
  override readonly name: string = 'JobError';
  constructor(
    readonly code: string,
    message: string,
    readonly kind: 'retryable' | 'permanent' | 'unknown_outcome',
  ) {
    super(message);
  }
}

/** Temporary problem; safe to try again later (e.g. provider unavailable before sending). */
export const retryable = (code: string, message: string) =>
  new JobError(code, message, 'retryable');
/** Will never succeed as is; stop and show it (e.g. provider rejected the payload). */
export const permanent = (code: string, message: string) =>
  new JobError(code, message, 'permanent');
/** The external effect may have happened (e.g. timeout after sending): a person reviews. */
export const unknownOutcome = (code: string, message: string) =>
  new JobError(code, message, 'unknown_outcome');
