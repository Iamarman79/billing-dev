import { INVOICE_STATES, InvoiceSummary, listEnvelope } from '@billing/validation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { StatusChip } from '../../components/ui/status-chip.js';
import { describeError } from '../../lib/errors.js';
import { formatDate, formatMoney } from '../../lib/format.js';
import { useApi } from '../../lib/use-api.js';
import { STATE_LABELS } from './invoice-shared.js';

/** S-07 Invoices (IMP-15): newest first, filtered by state; drafts open in the editor. */
export function InvoicesPage() {
  const call = useApi();
  const { session } = useSession();
  const canCreate = hasPermission(session, 'invoice.create');
  const [params, setParams] = useSearchParams();
  const state = params.get('state') ?? '';

  const list = useInfiniteQuery({
    queryKey: ['invoices', 'list', state],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '25' });
      if (state !== '') q.set('state', state);
      if (pageParam !== null) q.set('cursor', pageParam);
      return call(`/invoices?${q.toString()}`, { schema: listEnvelope(InvoiceSummary) });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <>
      <PageHeader
        title="Invoices"
        meta={
          <ScreenMeta id="S-07">
            Drafts, approvals and issued invoices. Totals always come from the server.
          </ScreenMeta>
        }
        action={
          canCreate && (
            <Button asChild>
              <Link to="/invoices/new">
                <Plus aria-hidden="true" />
                New invoice
              </Link>
            </Button>
          )
        }
      />
      <Card className="mb-4">
        <SelectField
          label="Show"
          className="max-w-xs"
          options={[
            { value: '', label: 'All invoices' },
            ...INVOICE_STATES.map((s) => ({ value: s, label: STATE_LABELS[s].label })),
          ]}
          value={state}
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value === '') next.delete('state');
            else next.set('state', e.target.value);
            setParams(next, { replace: true });
          }}
        />
      </Card>
      {list.isPending && <Skeleton className="h-40 w-full" />}
      {list.isError && (
        <InlineAlert tone="error" title="Invoices could not be loaded">
          {describeError(list.error)}
        </InlineAlert>
      )}
      {list.isSuccess && rows.length === 0 && (
        <EmptyState title={state === '' ? 'No invoices yet' : 'No invoices in this state'}>
          {canCreate && state === '' ? 'Create your first invoice.' : undefined}
        </EmptyState>
      )}
      {rows.length > 0 && (
        <Card>
          <div
            role="region"
            aria-label="Invoices table"
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[640px] text-left">
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Invoice
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Client
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Dates
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Total
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-border align-top">
                    <td className="py-3 pr-3">
                      <Link
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        to={
                          r.state === 'DRAFT' && canCreate
                            ? `/invoices/${r.id}/edit`
                            : `/invoices/${r.id}`
                        }
                      >
                        {r.number ??
                          `${r.state === 'DRAFT' ? 'Draft' : 'Unnumbered'} · ${r.id.slice(0, 8)}`}
                      </Link>
                    </td>
                    <td className="py-3 pr-3 break-words">{r.clientName ?? '—'}</td>
                    <td className="py-3 pr-3 text-caption">
                      {formatDate(r.issueDate)}
                      <span className="block text-muted-foreground">
                        due {formatDate(r.dueDate)}
                      </span>
                    </td>
                    <td className="py-3 pr-3 text-right tabular-nums">
                      {r.total === null || r.currency === null
                        ? '—'
                        : formatMoney(r.total, r.currency)}
                    </td>
                    <td className="py-3">
                      <StatusChip tone={STATE_LABELS[r.state].tone}>
                        {STATE_LABELS[r.state].label}
                      </StatusChip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.hasNextPage && (
            <div className="mt-4">
              <Button
                variant="secondary"
                pending={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
