/**
 * Health-probe contract shared by web, API and worker (IMP-01, TR-13, NFR-10).
 *
 * Health payloads are deliberately minimal: no configuration values, secrets,
 * hostnames, user data or financial data are ever included.
 */

export const SERVICE_NAMES = ['web', 'api', 'worker'] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

export type HealthStatus = 'ok' | 'degraded' | 'unavailable';

export interface HealthCheckResult {
  /** Stable check identifier, e.g. "runner" or (from IMP-02) "database". */
  readonly name: string;
  readonly status: HealthStatus;
}

export interface HealthPayload {
  readonly status: HealthStatus;
  readonly service: ServiceName;
  readonly version: string;
  /** ISO 8601 UTC timestamp at which the payload was produced. */
  readonly time: string;
  readonly checks: readonly HealthCheckResult[];
}

/** Overall status is the worst status among the checks; no checks means "ok". */
export function aggregateStatus(checks: readonly HealthCheckResult[]): HealthStatus {
  if (checks.some((c) => c.status === 'unavailable')) return 'unavailable';
  if (checks.some((c) => c.status === 'degraded')) return 'degraded';
  return 'ok';
}

export function buildHealthPayload(input: {
  service: ServiceName;
  version: string;
  checks?: readonly HealthCheckResult[];
  now?: Date;
}): HealthPayload {
  const checks = input.checks ?? [];
  return {
    status: aggregateStatus(checks),
    service: input.service,
    version: input.version,
    time: (input.now ?? new Date()).toISOString(),
    checks,
  };
}

/** HTTP status a probe should return for a given health status. */
export function httpStatusForHealth(status: HealthStatus): 200 | 503 {
  return status === 'unavailable' ? 503 : 200;
}

/** Runtime guard for payloads received over the network (used by the web app). */
export function isHealthPayload(value: unknown): value is HealthPayload {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.status === 'ok' || v.status === 'degraded' || v.status === 'unavailable') &&
    typeof v.service === 'string' &&
    (SERVICE_NAMES as readonly string[]).includes(v.service) &&
    typeof v.version === 'string' &&
    typeof v.time === 'string' &&
    Array.isArray(v.checks)
  );
}
