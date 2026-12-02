import { AuditEvent, listEnvelope } from '@billing/validation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { type SubmitEvent, useState } from 'react';
import type { z } from 'zod';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { EmptyState } from '../components/ui/empty-state.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { PageHeader } from '../components/ui/page-header.js';
import { SelectField } from '../components/ui/select-field.js';
import { Skeleton } from '../components/ui/skeleton.js';
import { StatusChip, type StatusTone } from '../components/ui/status-chip.js';
import { describeError } from '../lib/errors.js';
import { formatDateTime, useApi } from '../lib/use-api.js';

type Event = z.infer<typeof AuditEvent>;

/** Plain-language names for audit actions (unknown actions show their code). */
export const ACTION_LABELS: Record<string, string> = {
  'team.admin_bootstrapped': 'First administrator invited',
  'team.invitation_created': 'Invitation created',
  'team.invitation_sent': 'Invitation email sent',
  'team.invitation_send_failed': 'Invitation email failed',
  'team.invitation_renewed': 'Invitation renewed',
  'team.invitation_revoked': 'Invitation revoked',
  'team.invitation_accepted': 'Invitation accepted',
  'team.role_changed': 'Role changed',
  'team.user_deactivated': 'User deactivated',
  'team.user_reactivated': 'User reactivated',
  'team.mfa_reset': 'Two-step verification reset',
  'team.provider_block_failed': 'Sign-in block failed',
  'team.provider_unblock_failed': 'Sign-in unblock failed',
  'access.denied': 'Access denied',
};

const OUTCOME_TONE: Record<Event['outcome'], StatusTone> = {
  SUCCESS: 'success',
  DENIED: 'attention',
  FAILED: 'error',
};
const OUTCOME_LABEL: Record<Event['outcome'], string> = {
  SUCCESS: 'Succeeded',
  DENIED: 'Denied',
  FAILED: 'Failed',
};

interface Filters {
  outcome: string;
  action: string;
  from: string;
  to: string;
}
const EMPTY: Filters = { outcome: '', action: '', from: '', to: '' };

function summaryText(summary: Record<string, unknown>): string {
  return Object.entries(summary)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ');
}

/** S-16 Activity (IMP-07; SR-10.1; AT-21; D03 #8): read-only, newest first. */
export function ActivityPage() {
  const call = useApi();
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [filters, setFilters] = useState<Filters>(EMPTY);

  const events = useInfiniteQuery({
    queryKey: ['audit', filters],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }: { pageParam: string | null }) => {
      const params = new URLSearchParams({ limit: '25' });
      for (const key of ['outcome', 'action', 'from', 'to'] as const) {
        if (filters[key] !== '') params.set(key, filters[key]);
      }
      if (pageParam !== null) params.set('cursor', pageParam);
      return call(`/audit-logs?${params.toString()}`, { schema: listEnvelope(AuditEvent) });
    },
    getNextPageParam: (last) => last.nextCursor,
  });

  const apply = (event: SubmitEvent) => {
    event.preventDefault();
    setFilters(draft);
  };
  const rows = events.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <>
      <PageHeader
        title="Activity"
        meta={
          <span className="flex flex-wrap gap-x-2">
            <span>S-16</span>
            <span>Who did what, and when. Read-only; entries can never be changed.</span>
          </span>
        }
      />
      <Card className="mb-6">
        <form
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
          onSubmit={apply}
          aria-label="Filter activity"
        >
          <SelectField
            label="Outcome"
            options={[
              { value: '', label: 'All' },
              { value: 'SUCCESS', label: 'Succeeded' },
              { value: 'DENIED', label: 'Denied' },
              { value: 'FAILED', label: 'Failed' },
            ]}
            value={draft.outcome}
            onChange={(e) => {
              setDraft({ ...draft, outcome: e.target.value });
            }}
          />
          <SelectField
            label="Action"
            options={[
              { value: '', label: 'All' },
              ...Object.entries(ACTION_LABELS).map(([value, label]) => ({ value, label })),
            ]}
            value={draft.action}
            onChange={(e) => {
              setDraft({ ...draft, action: e.target.value });
            }}
          />
          <FormField
            label="From"
            type="date"
            value={draft.from}
            onChange={(e) => {
              setDraft({ ...draft, from: e.target.value });
            }}
          />
          <FormField
            label="To"
            type="date"
            value={draft.to}
            onChange={(e) => {
              setDraft({ ...draft, to: e.target.value });
            }}
          />
          <div className="flex gap-2">
            <Button type="submit">Apply</Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setDraft(EMPTY);
                setFilters(EMPTY);
              }}
            >
              Clear
            </Button>
          </div>
        </form>
      </Card>

      {events.isPending && <Skeleton className="h-40 w-full" />}
      {events.isError && (
        <InlineAlert tone="error" title="The activity log could not be loaded">
          {describeError(events.error)}
        </InlineAlert>
      )}
      {events.isSuccess && rows.length === 0 && <EmptyState title="No matching activity" />}
      {rows.length > 0 && (
        <Card>
          <div
            role="region"
            aria-label="Activity table"
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[720px] text-left">
              <caption className="sr-only">Activity, newest first</caption>
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    When
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Who
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    What
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Outcome
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Reference
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-t border-border align-top">
                    <td className="py-3 pr-3 text-caption whitespace-nowrap">
                      {formatDateTime(e.eventAt)}
                    </td>
                    <td className="py-3 pr-3">
                      {e.actor === null ? (
                        <span className="text-muted-foreground">System</span>
                      ) : (
                        <span>{e.actor.displayName}</span>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <p className="font-medium">{ACTION_LABELS[e.action] ?? e.action}</p>
                      {Object.keys(e.summary).length > 0 && (
                        <p className="text-caption text-muted-foreground break-all">
                          {summaryText(e.summary)}
                        </p>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <StatusChip tone={OUTCOME_TONE[e.outcome]}>
                        {OUTCOME_LABEL[e.outcome]}
                      </StatusChip>
                    </td>
                    <td className="py-3 font-mono text-caption break-all">
                      {e.requestId.slice(0, 8)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {events.hasNextPage && (
            <Button
              className="mt-4"
              variant="secondary"
              pending={events.isFetchingNextPage}
              onClick={() => {
                void events.fetchNextPage();
              }}
            >
              Load more
            </Button>
          )}
        </Card>
      )}
    </>
  );
}
