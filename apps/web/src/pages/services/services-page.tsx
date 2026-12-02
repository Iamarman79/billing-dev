import {
  Service,
  ServiceCategory,
  dataEnvelope,
  decimalString,
  listEnvelope,
} from '@billing/validation';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { useSearchParams } from 'react-router';
import { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { CheckboxField } from '../../components/ui/checkbox-field.js';
import { Dialog } from '../../components/ui/dialog.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { StatusChip } from '../../components/ui/status-chip.js';
import { TextareaField } from '../../components/ui/textarea-field.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { formatMoney, optional } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { useCurrencies } from '../clients/client-form.js';
import { type ListStatus, STATUS_OPTIONS } from '../clients/clients-page.js';

type ServiceDto = z.infer<typeof Service>;
type Category = z.infer<typeof ServiceCategory>;

const price = decimalString({ scale: 6 });
export const UNITS = ['SERVICE', 'HOUR', 'DAY', 'MONTH', 'PROJECT', 'UNIT'] as const;

export function useCategories() {
  const call = useApi();
  return useQuery({
    queryKey: ['services', 'categories'],
    queryFn: async () =>
      (await call('/service-categories', { schema: dataEnvelope(z.array(ServiceCategory)) })).data,
  });
}

type Editing =
  { kind: 'service'; service?: ServiceDto } | { kind: 'category'; category?: Category };

/** S-05 Services (IMP-10; SR-03): catalogue with exact decimal prices; archive, never delete. */
export function ServicesPage() {
  const call = useApi();
  const { session } = useSession();
  const canManage = hasPermission(session, 'service.manage');
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const status = (params.get('status') ?? 'active') as ListStatus;
  const categoryId = params.get('categoryId') ?? '';
  const [draftSearch, setDraftSearch] = useState(search);
  const [editing, setEditing] = useState<Editing | null>(null);
  const action = useAction({ invalidate: [['services']] });
  const categories = useCategories();

  const list = useInfiniteQuery({
    queryKey: ['services', 'list', search, status, categoryId],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ status, limit: '25' });
      if (search !== '') q.set('search', search);
      if (categoryId !== '') q.set('categoryId', categoryId);
      if (pageParam !== null) q.set('cursor', pageParam);
      return call(`/services?${q.toString()}`, { schema: listEnvelope(Service) });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  const open = (next: Editing) => {
    action.reset();
    setEditing(next);
  };
  const save = (message: string, fn: () => Promise<unknown>) => {
    void action
      .run(async () => {
        await fn();
        return message;
      })
      .then((ok) => {
        if (ok) setEditing(null);
      });
  };
  const errors = fieldErrors(action.error);
  const dialogError =
    action.error !== null && Object.keys(errors).length === 0 ? action.errorNotice() : null;
  const activeCategories = (categories.data ?? []).filter((c) => !c.archived);

  return (
    <>
      <PageHeader
        title="Services"
        meta={
          <ScreenMeta id="S-05">
            What you sell, with default prices and SAC/HSN codes. Prices are suggestions; each
            invoice line can change them.
          </ScreenMeta>
        }
        action={
          canManage && (
            <Button
              onClick={() => {
                open({ kind: 'service' });
              }}
            >
              <Plus aria-hidden="true" />
              New service
            </Button>
          )
        }
      />
      {editing === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}

      <Card className="mb-4">
        <form
          role="search"
          aria-label="Services"
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e: SubmitEvent) => {
            e.preventDefault();
            setParam('search', draftSearch.trim());
          }}
        >
          <FormField
            className="min-w-0 flex-1 basis-56"
            label="Search"
            type="search"
            hint="Name or SAC/HSN"
            value={draftSearch}
            onChange={(e) => {
              setDraftSearch(e.target.value);
            }}
          />
          <SelectField
            label="Category"
            options={[
              { value: '', label: 'All categories' },
              ...activeCategories.map((c) => ({ value: c.id, label: c.name })),
            ]}
            value={categoryId}
            onChange={(e) => {
              setParam('categoryId', e.target.value);
            }}
          />
          <SelectField
            label="Show"
            options={STATUS_OPTIONS}
            value={status}
            onChange={(e) => {
              setParam('status', e.target.value);
            }}
          />
          <Button type="submit" variant="secondary">
            <Search aria-hidden="true" />
            Search
          </Button>
        </form>
      </Card>

      <div className="grid gap-6">
        <div className="min-w-0">
          {list.isPending && <Skeleton className="h-40 w-full" />}
          {list.isError && (
            <InlineAlert tone="error" title="Services could not be loaded">
              {describeError(list.error)}
            </InlineAlert>
          )}
          {list.isSuccess && rows.length === 0 && (
            <EmptyState
              title={search === '' ? 'No services yet' : 'No services match your search'}
            />
          )}
          {rows.length > 0 && (
            <Card>
              <div
                role="region"
                aria-label="Services table"
                tabIndex={0}
                className="relative overflow-x-auto"
              >
                <table className="w-full min-w-[640px] text-left">
                  <thead className="text-caption text-muted-foreground">
                    <tr>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Service
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        SAC/HSN
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">
                        Default price
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Status
                      </th>
                      <th scope="col" className="py-2 font-medium">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((s) => (
                      <tr key={s.id} className="border-t border-border align-top">
                        <td className="py-3 pr-3">
                          <p className="font-medium">{s.name}</p>
                          <p className="text-caption text-muted-foreground">
                            {[s.categoryName, s.description]
                              .filter((v) => v !== null && v !== '')
                              .join(' · ')}
                          </p>
                        </td>
                        <td className="py-3 pr-3 font-mono">{s.sacHsn ?? '—'}</td>
                        <td className="py-3 pr-3 text-right tabular-nums">
                          {formatMoney(s.defaultPrice, s.currency)}
                          <span className="block text-caption text-muted-foreground">
                            per {s.unit.toLowerCase()}
                          </span>
                        </td>
                        <td className="py-3 pr-3">
                          <StatusChip tone={s.archived ? 'neutral' : 'success'}>
                            {s.archived ? 'Archived' : 'Active'}
                          </StatusChip>
                        </td>
                        <td className="py-3">
                          {canManage && (
                            <div className="flex flex-wrap justify-end gap-2">
                              {!s.archived && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  aria-label={`Edit ${s.name}`}
                                  onClick={() => {
                                    open({ kind: 'service', service: s });
                                  }}
                                >
                                  Edit
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                aria-label={`${s.archived ? 'Restore' : 'Archive'} ${s.name}`}
                                onClick={() => {
                                  save(
                                    s.archived ? `${s.name} restored.` : `${s.name} archived.`,
                                    () =>
                                      call(
                                        `/services/${s.id}/${s.archived ? 'unarchive' : 'archive'}`,
                                        {
                                          method: 'POST',
                                          body: { expectedRevision: s.revision },
                                          schema: dataEnvelope(Service),
                                        },
                                      ),
                                  );
                                }}
                              >
                                {s.archived ? 'Restore' : 'Archive'}
                              </Button>
                            </div>
                          )}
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
        </div>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Categories</CardTitle>
            {canManage && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  open({ kind: 'category' });
                }}
              >
                <Plus aria-hidden="true" />
                Add category
              </Button>
            )}
          </div>
          {categories.data?.length === 0 && (
            <div className="mt-3">
              <EmptyState title="No categories yet">
                Categories are optional, for grouping.
              </EmptyState>
            </div>
          )}
          <ul className="mt-3 flex flex-wrap gap-2">
            {(categories.data ?? []).map((c) => (
              <li
                key={c.id}
                className="flex items-center gap-1 rounded-[var(--radius-control)] border border-border px-2 py-1"
              >
                <span className={c.archived ? 'text-muted-foreground line-through' : ''}>
                  {c.name}
                </span>
                {c.archived && <span className="sr-only">(archived)</span>}
                {canManage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit category ${c.name}`}
                    onClick={() => {
                      open({ kind: 'category', category: c });
                    }}
                  >
                    Edit
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {editing?.kind === 'service' && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          title={editing.service === undefined ? 'New service' : `Edit ${editing.service.name}`}
          description={
            editing.service === undefined
              ? undefined
              : 'Changes affect new invoice lines only. Existing documents keep their prices.'
          }
        >
          <NoticeBanner notice={dialogError} />
          <ServiceForm
            initial={editing.service}
            categories={activeCategories}
            pending={action.pending}
            errors={errors}
            onSubmit={(body) => {
              const s = editing.service;
              save(s === undefined ? `${body.name} added.` : `${body.name} saved.`, () =>
                call(s === undefined ? '/services' : `/services/${s.id}`, {
                  method: s === undefined ? 'POST' : 'PUT',
                  body: s === undefined ? body : { ...body, expectedRevision: s.revision },
                  schema: dataEnvelope(Service),
                }),
              );
            }}
          />
        </Dialog>
      )}

      {editing?.kind === 'category' && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          title={editing.category === undefined ? 'Add category' : `Edit ${editing.category.name}`}
        >
          <NoticeBanner notice={dialogError} />
          <CategoryForm
            initial={editing.category}
            pending={action.pending}
            error={errors.name}
            onSubmit={(name, archived) => {
              const c = editing.category;
              save(c === undefined ? `Category ${name} added.` : `Category ${name} saved.`, () =>
                call(c === undefined ? '/service-categories' : `/service-categories/${c.id}`, {
                  method: c === undefined ? 'POST' : 'PUT',
                  body: c === undefined ? { name } : { name, archived },
                  schema: dataEnvelope(ServiceCategory),
                }),
              );
            }}
          />
        </Dialog>
      )}
    </>
  );
}

interface ServiceBody {
  categoryId?: string;
  name: string;
  description: string;
  sacHsn?: string;
  unit: string;
  defaultPrice: string;
  currency: string;
}

function ServiceForm(props: {
  initial: ServiceDto | undefined;
  categories: readonly Category[];
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (body: ServiceBody) => void;
}) {
  const i = props.initial;
  const currencies = useCurrencies();
  const [name, setName] = useState(i?.name ?? '');
  const [description, setDescription] = useState(i?.description ?? '');
  const [categoryId, setCategoryId] = useState(i?.categoryId ?? '');
  const [sac, setSac] = useState(i?.sacHsn ?? '');
  const [unit, setUnit] = useState(i?.unit ?? 'SERVICE');
  const [amount, setAmount] = useState(i?.defaultPrice ?? '');
  const [currency, setCurrency] = useState(i?.currency ?? 'INR');
  const priceProblem =
    amount.trim() !== '' && !price.safeParse(amount.trim()).success
      ? 'Enter a price like 1500 or 1500.50 (up to 6 decimals, no commas)'
      : undefined;
  const unitOptions = (UNITS as readonly string[]).includes(unit) ? UNITS : [...UNITS, unit];

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e: SubmitEvent) => {
        e.preventDefault();
        const s = optional(sac);
        props.onSubmit({
          ...(categoryId === '' ? {} : { categoryId }),
          name: name.trim(),
          description: description.trim(),
          ...(s === undefined ? {} : { sacHsn: s }),
          unit,
          defaultPrice: amount.trim(),
          currency,
        });
      }}
    >
      <FormField
        label="Name"
        required
        value={name}
        error={props.errors.name}
        onChange={(e) => {
          setName(e.target.value);
        }}
      />
      <TextareaField
        label="Description (shown on invoices)"
        value={description}
        error={props.errors.description}
        onChange={(e) => {
          setDescription(e.target.value);
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="Category"
          options={[
            { value: '', label: 'None' },
            ...props.categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
          }}
        />
        <FormField
          label="SAC/HSN code"
          hint="4–8 digits"
          inputMode="numeric"
          maxLength={8}
          value={sac}
          error={props.errors.sacHsn}
          onChange={(e) => {
            setSac(e.target.value);
          }}
        />
        <FormField
          label="Default price"
          required
          inputMode="decimal"
          value={amount}
          error={priceProblem ?? props.errors.defaultPrice}
          onChange={(e) => {
            setAmount(e.target.value);
          }}
        />
        <SelectField
          label="Currency"
          options={(currencies.data ?? [{ code: currency, name: currency }]).map((c) => ({
            value: c.code,
            label: c.code,
          }))}
          value={currency}
          onChange={(e) => {
            setCurrency(e.target.value);
          }}
        />
        <SelectField
          label="Unit"
          options={unitOptions.map((u) => ({
            value: u,
            label: u.charAt(0) + u.slice(1).toLowerCase(),
          }))}
          value={unit}
          onChange={(e) => {
            setUnit(e.target.value);
          }}
        />
      </div>
      {props.errors.currency !== undefined && (
        <p className="text-caption text-destructive">{props.errors.currency}</p>
      )}
      <Button
        type="submit"
        pending={props.pending}
        disabled={name.trim() === '' || amount.trim() === '' || priceProblem !== undefined}
      >
        Save service
      </Button>
    </form>
  );
}

function CategoryForm(props: {
  initial: Category | undefined;
  pending: boolean;
  error: string | undefined;
  onSubmit: (name: string, archived: boolean) => void;
}) {
  const [name, setName] = useState(props.initial?.name ?? '');
  const [archived, setArchived] = useState(props.initial?.archived ?? false);
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e: SubmitEvent) => {
        e.preventDefault();
        props.onSubmit(name.trim(), archived);
      }}
    >
      <FormField
        label="Category name"
        required
        value={name}
        error={props.error}
        onChange={(e) => {
          setName(e.target.value);
        }}
      />
      {props.initial !== undefined && (
        <CheckboxField
          label="Archived"
          hint="Hidden when choosing a category for a service"
          checked={archived}
          onChange={(e) => {
            setArchived(e.target.checked);
          }}
        />
      )}
      <Button type="submit" pending={props.pending} disabled={name.trim() === ''}>
        Save category
      </Button>
    </form>
  );
}
