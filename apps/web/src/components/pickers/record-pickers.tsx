import { ClientSummary, Service, listEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { useDeferredValue, useId, useState } from 'react';
import { Link } from 'react-router';
import type { z } from 'zod';
import { describeError } from '../../lib/errors.js';
import { formatMoney } from '../../lib/format.js';
import { useApi } from '../../lib/use-api.js';
import { Button } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';

type ClientDto = z.infer<typeof ClientSummary>;
type ServiceDto = z.infer<typeof Service>;

/**
 * Search-and-choose picker (IMP-10; used by the invoice editor, IMP-15). Lists only
 * ACTIVE records: archived clients and services can't be chosen for new documents
 * (SR-03; the API refuses them as well). Results are plain buttons, so it works with
 * keyboard and screen readers without a custom combobox.
 */
function RecordPicker<T extends { id: string }>(props: {
  label: string;
  path: string;
  schema: z.ZodType<{ data: T[] }>;
  queryKey: string;
  selected: T | null;
  describe: (item: T) => { title: string; detail: string };
  onSelect: (item: T | null) => void;
  footer?: React.ReactNode;
}) {
  const call = useApi();
  const listId = useId();
  const [search, setSearch] = useState('');
  const term = useDeferredValue(search.trim());
  const results = useQuery({
    queryKey: [props.queryKey, 'picker', term],
    enabled: props.selected === null,
    queryFn: async () => {
      const q = new URLSearchParams({ status: 'active', limit: '10' });
      if (term !== '') q.set('search', term);
      return (await call(`${props.path}?${q.toString()}`, { schema: props.schema })).data;
    },
  });

  if (props.selected !== null) {
    const d = props.describe(props.selected);
    return (
      <div className="flex flex-col gap-1">
        <span className="text-label font-medium">{props.label}</span>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-input-border p-3">
          <span className="min-w-0">
            <span className="block font-medium">{d.title}</span>
            <span className="block text-caption text-muted-foreground">{d.detail}</span>
          </span>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Change ${props.label.toLowerCase()}`}
            onClick={() => {
              props.onSelect(null);
            }}
          >
            Change
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <FormField
        label={props.label}
        type="search"
        hint="Type to search; archived records are not shown"
        aria-controls={listId}
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
        }}
      />
      <div id={listId} aria-live="polite">
        {results.isError && (
          <p className="text-caption text-destructive">{describeError(results.error)}</p>
        )}
        {results.data?.length === 0 && (
          <p className="text-caption text-muted-foreground">No matches.</p>
        )}
        <ul className="grid gap-1" aria-label={`${props.label} results`}>
          {(results.data ?? []).map((item) => {
            const d = props.describe(item);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="w-full rounded-[var(--radius-control)] border border-border px-3 py-2 text-left hover:bg-neutral-bg max-md:min-h-11"
                  onClick={() => {
                    props.onSelect(item);
                  }}
                >
                  <span className="block font-medium">{d.title}</span>
                  <span className="block text-caption text-muted-foreground">{d.detail}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {props.footer}
    </div>
  );
}

export function ClientPicker(props: {
  selected: ClientDto | null;
  onSelect: (client: ClientDto | null) => void;
  /** Where "Create a new client" should come back to, e.g. the current draft. */
  returnTo?: string;
}) {
  return (
    <RecordPicker
      label="Client"
      path="/clients"
      queryKey="clients"
      schema={listEnvelope(ClientSummary)}
      selected={props.selected}
      onSelect={props.onSelect}
      describe={(c) => ({
        title: c.name,
        detail: [c.taxId, c.defaultCurrency, `${String(c.defaultTermsDays)} days`]
          .filter((v) => v !== null)
          .join(' · '),
      })}
      footer={
        props.returnTo === undefined ? undefined : (
          <Link
            className="text-caption text-primary underline"
            to={`/clients?new=1&returnTo=${encodeURIComponent(props.returnTo)}`}
          >
            Create a new client
          </Link>
        )
      }
    />
  );
}

export function ServicePicker(props: {
  selected: ServiceDto | null;
  onSelect: (service: ServiceDto | null) => void;
}) {
  return (
    <RecordPicker
      label="Service"
      path="/services"
      queryKey="services"
      schema={listEnvelope(Service)}
      selected={props.selected}
      onSelect={props.onSelect}
      describe={(s) => ({
        title: s.name,
        detail: [s.sacHsn, `${formatMoney(s.defaultPrice, s.currency)} per ${s.unit.toLowerCase()}`]
          .filter((v) => v !== null)
          .join(' · '),
      })}
    />
  );
}
