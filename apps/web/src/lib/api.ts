import { ErrorEnvelope, type ErrorCode, type FieldErrorDto } from '@billing/validation';
import type { z } from 'zod';
import { apiBaseUrl } from '../api-health.js';

export const API_BASE = apiBaseUrl(import.meta.env.VITE_API_BASE_URL);

/** A failed API call with the server's safe error envelope (SRS §15). */
export class ApiRequestError extends Error {
  override readonly name = 'ApiRequestError';
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK_ERROR' | 'BAD_RESPONSE',
    message: string,
    readonly fields: readonly FieldErrorDto[] = [],
    readonly requestId?: string,
    readonly latestRevision?: number,
  ) {
    super(message);
  }
}

export interface ApiRequestOptions<S extends z.ZodType> {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  readonly body?: unknown;
  readonly token: string | null;
  /** Response contract; the parsed `data` is returned. */
  readonly schema: S;
  readonly signal?: AbortSignal;
  /** Extra request headers, e.g. Idempotency-Key (IMP-14/17). */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Calls /api/v1 with the bearer token. Never throws raw errors: failures become
 * ApiRequestError with a stable code. Successful bodies are validated against the
 * contract; a mismatch is treated as an error, never shown as data.
 */
export async function apiRequest<S extends z.ZodType>(
  path: string,
  options: ApiRequestOptions<S>,
): Promise<z.output<S>> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      method: options.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.token === null ? {} : { Authorization: `Bearer ${options.token}` }),
        ...options.headers,
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch {
    throw new ApiRequestError(
      0,
      'NETWORK_ERROR',
      'Could not reach the server. Check your connection and try again.',
    );
  }
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const envelope = ErrorEnvelope.safeParse(json);
    if (envelope.success) {
      const e = envelope.data;
      throw new ApiRequestError(
        res.status,
        e.error.code,
        e.error.message,
        e.error.fields,
        e.requestId,
        e.error.latestRevision,
      );
    }
    throw new ApiRequestError(
      res.status,
      'BAD_RESPONSE',
      `The server returned an unexpected response (HTTP ${String(res.status)}).`,
    );
  }
  const body = (options.schema as z.ZodType).safeParse(json);
  if (!body.success)
    throw new ApiRequestError(
      res.status,
      'BAD_RESPONSE',
      'The server returned an unexpected response.',
    );
  return body.data as z.output<S>;
}

/**
 * POSTs to /api/v1 and returns the response as a file (report exports, IMP-34/35).
 * Errors use the same envelope handling as apiRequest.
 */
export async function apiDownload(
  path: string,
  options: { body: unknown; token: string | null },
): Promise<{ blob: Blob; filename: string }> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.token === null ? {} : { Authorization: `Bearer ${options.token}` }),
      },
      body: JSON.stringify(options.body),
    });
  } catch {
    throw new ApiRequestError(
      0,
      'NETWORK_ERROR',
      'Could not reach the server. Check your connection and try again.',
    );
  }
  if (!res.ok) {
    const json: unknown = await res.json().catch(() => undefined);
    const envelope = ErrorEnvelope.safeParse(json);
    if (envelope.success)
      throw new ApiRequestError(
        res.status,
        envelope.data.error.code,
        envelope.data.error.message,
        envelope.data.error.fields,
        envelope.data.requestId,
      );
    throw new ApiRequestError(
      res.status,
      'BAD_RESPONSE',
      `The server returned an unexpected response (HTTP ${String(res.status)}).`,
    );
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'report';
  return { blob: await res.blob(), filename };
}
