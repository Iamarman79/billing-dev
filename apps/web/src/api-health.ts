import { type HealthPayload, type HealthStatus, isHealthPayload } from '@billing/shared';

export type ApiHealthResult =
  | { readonly kind: 'ok'; readonly payload: HealthPayload }
  | { readonly kind: 'unreachable'; readonly reason: string };

/** Base URL for API calls; empty means same origin (dev/preview proxy). */
export function apiBaseUrl(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

/**
 * Fetches API readiness (IMP-02: includes the database check). Never throws:
 * network, HTTP and shape failures are reported as "unreachable" so the UI shows a
 * failure, not fabricated data. A 503 that carries a valid health payload means the
 * API is reachable but not ready, and is returned as a payload.
 */
export async function fetchApiHealth(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ApiHealthResult> {
  try {
    const res = await fetchImpl(`${baseUrl}/health/ready`, {
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok && res.status !== 503) {
      return { kind: 'unreachable', reason: `HTTP ${String(res.status)}` };
    }
    const body: unknown = await res.json().catch(() => undefined);
    if (!isHealthPayload(body)) {
      return {
        kind: 'unreachable',
        reason: res.ok ? 'Unexpected response' : `HTTP ${String(res.status)}`,
      };
    }
    return { kind: 'ok', payload: body };
  } catch {
    return { kind: 'unreachable', reason: 'Network error' };
  }
}

/** Plain-language label for a readiness check result (text, not colour alone). */
export function describeCheck(name: string, status: HealthStatus): string {
  if (name === 'database') {
    if (status === 'ok') return 'Connected';
    if (status === 'degraded') return 'Not configured (run pnpm db:up)';
    return 'Cannot connect';
  }
  if (status === 'ok') return 'OK';
  if (status === 'degraded') return 'Degraded';
  return 'Unavailable';
}

/** Plain-language label for the overall readiness of the API. */
export function describeOverall(status: HealthStatus): string {
  if (status === 'ok') return 'Ready';
  if (status === 'degraded') return 'Running with warnings';
  return 'Not ready';
}
