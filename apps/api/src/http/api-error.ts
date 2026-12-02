import { ERROR_CATALOG, type ErrorCode, type FieldErrorDto } from '@billing/validation';

/**
 * The only way handlers report failures to clients (IMP-03). Each code maps to a fixed
 * HTTP status and a generic, safe default message from the catalog. Never put user
 * data, SQL, hostnames or secrets in `message`.
 */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly status: number;
  readonly fields: readonly FieldErrorDto[];
  readonly latestRevision: number | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    readonly code: ErrorCode,
    options: {
      message?: string;
      fields?: readonly FieldErrorDto[];
      latestRevision?: number;
      retryAfterSeconds?: number;
    } = {},
  ) {
    super(options.message ?? ERROR_CATALOG[code].message);
    this.status = ERROR_CATALOG[code].status;
    this.fields = options.fields ?? [];
    this.latestRevision = options.latestRevision;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export const malformed = (message: string, fields: readonly FieldErrorDto[] = []) =>
  new ApiError('MALFORMED_REQUEST', { message, fields });

export const revisionConflict = (latestRevision: number) =>
  new ApiError('REVISION_CONFLICT', { latestRevision });
