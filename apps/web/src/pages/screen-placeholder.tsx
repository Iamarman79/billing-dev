import type { Screen } from '../app/screens.js';
import { EmptyState } from '../components/ui/empty-state.js';
import { PageHeader } from '../components/ui/page-header.js';
import { StatusChip } from '../components/ui/status-chip.js';

/**
 * Placeholder for a protected screen (IMP-04 acceptance: "route placeholders gated;
 * no fake live totals"). Shows what the screen will do and which task delivers it,
 * and no invented data of any kind.
 */
export function ScreenPlaceholder(props: { screen: Screen }) {
  const { screen } = props;
  return (
    <>
      <PageHeader
        title={screen.title}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <span>{screen.id}</span>
            <StatusChip tone="info">Planned · {screen.deliveredBy}</StatusChip>
            {screen.phase === 'P1' && <StatusChip tone="neutral">Complete v1 (P1)</StatusChip>}
          </span>
        }
      />
      <EmptyState title="This screen is not available yet">
        <p>{screen.summary}</p>
      </EmptyState>
    </>
  );
}
