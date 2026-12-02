import type { HealthStatus } from '@billing/shared';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import { apiBaseUrl, describeCheck, describeOverall, fetchApiHealth } from '../api-health.js';
import { Button } from '../components/ui/button.js';
import { Card, CardTitle } from '../components/ui/card.js';
import { Skeleton } from '../components/ui/skeleton.js';
import { StatusChip, type StatusTone } from '../components/ui/status-chip.js';
import { PublicLayout } from './public-layout.js';

const API_BASE = apiBaseUrl(import.meta.env.VITE_API_BASE_URL);
const CHECK_LABELS: Record<string, string> = { database: 'Database' };

function tone(status: HealthStatus): StatusTone {
  if (status === 'ok') return 'success';
  if (status === 'degraded') return 'attention';
  return 'error';
}

/** API readiness (IMP-01/02), served from the TanStack Query cache. */
export function SystemStatusCard() {
  const query = useQuery({
    queryKey: ['system', 'health'],
    queryFn: ({ signal }) => fetchApiHealth(API_BASE, fetch, signal),
    staleTime: 10_000,
  });
  const result = query.data;
  return (
    <Card aria-labelledby="status-heading">
      <CardTitle id="status-heading">System status</CardTitle>
      <div role="status" aria-live="polite" className="mt-3">
        {result === undefined && (
          <>
            <span className="sr-only">Checking API status…</span>
            <Skeleton className="h-6 w-48" />
          </>
        )}
        {result?.kind === 'ok' && (
          <>
            <p className="flex flex-wrap items-center gap-2">
              <StatusChip tone="success">API reachable</StatusChip>
              <span className="tabular">version {result.payload.version}</span>
              <StatusChip tone={tone(result.payload.status)}>
                {describeOverall(result.payload.status)}
              </StatusChip>
            </p>
            {result.payload.checks.length > 0 && (
              <ul
                aria-label="Readiness checks"
                className="mt-3 divide-y divide-border border-t border-border"
              >
                {result.payload.checks.map((check) => (
                  <li key={check.name} className="flex items-center gap-3 py-2">
                    <span className="min-w-24 font-medium">
                      {CHECK_LABELS[check.name] ?? check.name}
                    </span>
                    <StatusChip tone={tone(check.status)}>
                      {describeCheck(check.name, check.status)}
                    </StatusChip>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {result?.kind === 'unreachable' && (
          <p className="flex flex-wrap items-center gap-2">
            <StatusChip tone="error">API unreachable</StatusChip> {result.reason}
          </p>
        )}
      </div>
      <Button
        variant="secondary"
        className="mt-4"
        pending={query.isFetching}
        onClick={() => {
          void query.refetch();
        }}
      >
        <RefreshCw aria-hidden="true" />
        Check again
      </Button>
    </Card>
  );
}

/** Public page: no session needed; shows only service health (no business data). */
export function SystemStatusPage() {
  return (
    <PublicLayout>
      <h1 className="mb-4 text-h1 font-semibold">System status</h1>
      <SystemStatusCard />
      <p className="mt-6">
        <Link className="text-primary underline underline-offset-2" to="/login">
          Back to sign in
        </Link>
      </p>
    </PublicLayout>
  );
}
