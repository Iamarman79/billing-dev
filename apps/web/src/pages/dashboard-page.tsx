import type { Screen } from '../app/screens.js';
import { useSession } from '../app/session.js';
import { Card } from '../components/ui/card.js';
import { PageHeader } from '../components/ui/page-header.js';
import { StatusChip } from '../components/ui/status-chip.js';
import { SystemStatusCard } from './system-status.js';

const METRICS = ['Billed', 'Collected', 'Outstanding', 'Overdue'] as const;

/**
 * S-03 placeholder. Metric tiles say "Not available": an absent figure must never be
 * shown as ₹0 (UXD §06 "a failed query shows unavailable, not ₹0").
 */
export function DashboardPage(props: { screen: Screen }) {
  const { session } = useSession();
  return (
    <>
      <PageHeader
        title="Dashboard"
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <span>{props.screen.id}</span>
            <StatusChip tone="info">Planned · {props.screen.deliveredBy}</StatusChip>
          </span>
        }
      />
      <p className="mb-4">Welcome, {session?.user.name ?? ''}.</p>
      <ul
        aria-label="Financial overview"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        {METRICS.map((label) => (
          <li key={label}>
            <Card className="h-full">
              <h2 className="text-label font-medium text-muted-foreground">{label}</h2>
              <p className="mt-2 text-h2 font-semibold">Not available</p>
              <p className="text-caption text-muted-foreground">
                No figures until invoicing is live.
              </p>
            </Card>
          </li>
        ))}
      </ul>
      <div className="mt-6 max-w-xl">
        <SystemStatusCard />
      </div>
    </>
  );
}
