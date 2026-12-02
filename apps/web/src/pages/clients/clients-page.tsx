import { ClientCreated, ClientSummary, dataEnvelope, listEnvelope } from '@billing/validation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Dialog } from '../../components/ui/dialog.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { StatusChip } from '../../components/ui/status-chip.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { ClientForm, type ClientFields, TAX_STATUS_LABELS } from './client-form.js';

export type ListStatus = 'active' | 'archived' | 'all';
export const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All' },
];

/** Where a "create client" started from (e.g. an invoice draft), validated as internal. */
export function safeReturnTo(raw: string | null): string | null {
  if (raw === null || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\'))
    return null;
  return raw;
}

/** S-04 Clients (IMP-10; SR-03): search, filter, create; archived ones hidden by default. */
export function ClientsPage() {
  const call = useApi();
  const navigate = useNavigate();
  const { session } = useSession();
  const canManage = hasPermission(session, 'client.manage');
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const status = (params.get('status') ?? 'active') as ListStatus;
  const returnTo = safeReturnTo(params.get('returnTo'));
  const [draftSearch, setDraftSearch] = useState(search);
  const [creating, setCreating] = useState(params.get('new') === '1' && canManage);
  const create = useAction({ invalidate: [['clients']] });

  const list = useInfiniteQuery({
    queryKey: ['clients', 'list', search, status],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ status, limit: '25' });
      if (search !== '') q.set('search', search);
      if (pageParam !== null) q.set('cursor', pageParam);
      return call(`/clients?${q.toString()}`, { schema: listEnvelope(ClientSummary) });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];

  const applySearch = (event: SubmitEvent) => {
    event.preventDefault();
    const next = new URLSearchParams(params);
    if (draftSearch.trim() === '') next.delete('search');
    else next.set('search', draftSearch.trim());
    setParams(next, { replace: true });
  };

  const onCreate = (fields: ClientFields) => {
    void create
      .run(async () => {
        const res = await call('/clients', {
          method: 'POST',
          body: fields,
          schema: dataEnvelope(ClientCreated),
        });
        const query = returnTo === null ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
        void navigate(`/clients/${res.data.client.id}${query}`, {
          state: { created: true, possibleDuplicates: res.data.possibleDuplicates },
        });
        return `Client ${res.data.client.name} created.`;
      })
      .then((ok) => {
        if (ok) setCreating(false);
      });
  };

  return (
    <>
      <PageHeader
        title="Clients"
        meta={
          <ScreenMeta id="S-04">
            People and companies you bill. Archived clients stay on old documents but can’t be
            chosen for new ones.
          </ScreenMeta>
        }
        action={
          canManage && (
            <Button
              onClick={() => {
                create.reset();
                setCreating(true);
              }}
            >
              <Plus aria-hidden="true" />
              New client
            </Button>
          )
        }
      />
      {returnTo !== null && (
        <InlineAlert tone="info" title="Choosing a client for your draft" className="mb-4">
          Create or open the client, then use “Back to your draft”.{' '}
          <Link className="underline" to={returnTo}>
            Return now without choosing
          </Link>
        </InlineAlert>
      )}
      <NoticeBanner notice={create.notice} />

      <Card className="mb-4">
        <form
          role="search"
          aria-label="Clients"
          className="flex flex-wrap items-end gap-3"
          onSubmit={applySearch}
        >
          <FormField
            className="min-w-0 flex-1 basis-56"
            label="Search"
            type="search"
            hint="Name, email or tax ID"
            value={draftSearch}
            onChange={(e) => {
              setDraftSearch(e.target.value);
            }}
          />
          <SelectField
            label="Show"
            options={STATUS_OPTIONS}
            value={status}
            onChange={(e) => {
              const next = new URLSearchParams(params);
              next.set('status', e.target.value);
              setParams(next, { replace: true });
            }}
          />
          <Button type="submit" variant="secondary">
            <Search aria-hidden="true" />
            Search
          </Button>
        </form>
      </Card>

      {list.isPending && <Skeleton className="h-40 w-full" />}
      {list.isError && (
        <InlineAlert tone="error" title="Clients could not be loaded">
          {describeError(list.error)}
        </InlineAlert>
      )}
      {list.isSuccess && rows.length === 0 && (
        <EmptyState title={search === '' ? 'No clients yet' : 'No clients match your search'}>
          {search === '' && canManage ? 'Add your first client to start invoicing.' : undefined}
        </EmptyState>
      )}
      {rows.length > 0 && (
        <Card>
          <div
            role="region"
            aria-label="Clients table"
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[560px] text-left">
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Name
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Tax
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Currency · terms
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className="border-t border-border align-top">
                    <td className="py-3 pr-3">
                      <Link
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        to={`/clients/${c.id}${returnTo === null ? '' : `?returnTo=${encodeURIComponent(returnTo)}`}`}
                      >
                        {c.name}
                      </Link>
                      <p className="text-caption text-muted-foreground">{c.country}</p>
                    </td>
                    <td className="py-3 pr-3">
                      <p>{TAX_STATUS_LABELS[c.taxStatus]}</p>
                      {c.taxId !== null && (
                        <p className="font-mono text-caption break-all">{c.taxId}</p>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      {c.defaultCurrency} · {c.defaultTermsDays} days
                    </td>
                    <td className="py-3">
                      <StatusChip tone={c.archived ? 'neutral' : 'success'}>
                        {c.archived ? 'Archived' : 'Active'}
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
                onClick={() => {
                  void list.fetchNextPage();
                }}
              >
                Load more
              </Button>
            </div>
          )}
        </Card>
      )}

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title="New client"
        description="Only the name, country, tax status, currency and terms are needed to start."
      >
        {create.error !== null && Object.keys(fieldErrors(create.error)).length === 0 && (
          <NoticeBanner notice={create.errorNotice()} />
        )}
        <ClientForm
          submitLabel="Create client"
          pending={create.pending}
          errors={fieldErrors(create.error)}
          onSubmit={onCreate}
        />
      </Dialog>
    </>
  );
}
