import {
  type ClientAddress,
  type ClientContact,
  ClientDetail,
  dataEnvelope,
} from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Pencil, Plus } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import type { z } from 'zod';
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
import { describeError, fieldErrors } from '../../lib/errors.js';
import { optional } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { formatDateTime, useApi } from '../../lib/use-api.js';
import { ClientForm, type ClientFields, TAX_STATUS_LABELS } from './client-form.js';
import { safeReturnTo } from './clients-page.js';

type Contact = z.infer<typeof ClientContact>;
type Address = z.infer<typeof ClientAddress>;

type Editing =
  | { kind: 'client' }
  | { kind: 'archive' }
  | { kind: 'contact'; contact?: Contact }
  | { kind: 'address'; address?: Address };

interface CreatedState {
  created?: boolean;
  possibleDuplicates?: { id: string; name: string; archived: boolean }[];
}

/** Adds clientId to a return path, keeping any query it already has. */
export function withClientId(returnTo: string, clientId: string): string {
  return `${returnTo}${returnTo.includes('?') ? '&' : '?'}clientId=${encodeURIComponent(clientId)}`;
}

/** S-04 client detail (IMP-10; SR-03): details, contacts, addresses, archive. */
export function ClientDetailPage() {
  const { clientId = '' } = useParams();
  const call = useApi();
  const { session } = useSession();
  const canManage = hasPermission(session, 'client.manage');
  const location = useLocation();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const created = (location.state ?? {}) as CreatedState;
  const [editing, setEditing] = useState<Editing | null>(null);
  const action = useAction({ invalidate: [['clients']] });

  const client = useQuery({
    queryKey: ['clients', 'detail', clientId],
    queryFn: async () =>
      (await call(`/clients/${clientId}`, { schema: dataEnvelope(ClientDetail) })).data,
  });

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
  const send = (path: string, method: 'POST' | 'PUT', body: unknown) =>
    call(path, { method, body, schema: dataEnvelope(ClientDetail) });

  const placeholderHeader = (
    <PageHeader
      title="Client details"
      meta={<ScreenMeta id="S-04">Contacts, addresses and tax details for one client.</ScreenMeta>}
    />
  );
  if (client.isPending)
    return (
      <>
        {placeholderHeader}
        <Skeleton className="h-64 w-full" />
      </>
    );
  if (client.isError)
    return (
      <>
        {placeholderHeader}
        <InlineAlert tone="error" title="This client could not be loaded">
          {describeError(client.error)}{' '}
          <Link className="underline" to="/clients">
            Back to clients
          </Link>
        </InlineAlert>
      </>
    );
  const c = client.data;
  const base = `/clients/${c.id}`;
  const contacts = c.contacts.filter((x) => !x.archived);
  const addresses = c.addresses.filter((x) => !x.archived);
  const errors = fieldErrors(action.error);
  const dialogError =
    action.error !== null && Object.keys(errors).length === 0 ? action.errorNotice() : null;

  return (
    <>
      <p className="mb-2">
        <Link
          className="inline-flex items-center gap-1 text-caption text-muted-foreground hover:underline"
          to={returnTo === null ? '/clients' : `/clients?returnTo=${encodeURIComponent(returnTo)}`}
        >
          <ArrowLeft aria-hidden="true" className="size-4" /> All clients
        </Link>
      </p>
      <PageHeader
        title={c.name}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <StatusChip tone={c.archived ? 'neutral' : 'success'}>
              {c.archived ? 'Archived' : 'Active'}
            </StatusChip>
            <span>{TAX_STATUS_LABELS[c.taxStatus]}</span>
            {c.taxId !== null && <span className="font-mono break-all">{c.taxId}</span>}
          </span>
        }
        action={
          canManage && (
            <div className="flex flex-wrap gap-2">
              {!c.archived && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    open({ kind: 'client' });
                  }}
                >
                  <Pencil aria-hidden="true" />
                  Edit
                </Button>
              )}
              {c.archived ? (
                <Button
                  variant="secondary"
                  pending={action.pending}
                  onClick={() => {
                    save(`${c.name} is active again.`, () =>
                      send(`${base}/unarchive`, 'POST', { expectedRevision: c.revision }),
                    );
                  }}
                >
                  Restore
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    open({ kind: 'archive' });
                  }}
                >
                  Archive
                </Button>
              )}
            </div>
          )
        }
      />

      {created.created === true && action.notice === null && (
        <div role="status" aria-live="polite">
          <InlineAlert tone="success" title={`Client ${c.name} created.`} className="mb-4" />
        </div>
      )}
      {(created.possibleDuplicates?.length ?? 0) > 0 && (
        <InlineAlert
          tone="warning"
          title="A client with the same name already exists"
          className="mb-4"
        >
          Check this isn’t a duplicate:{' '}
          {created.possibleDuplicates?.map((d, n) => (
            <span key={d.id}>
              {n > 0 && ', '}
              <Link className="underline" to={`/clients/${d.id}`}>
                {d.name}
                {d.archived ? ' (archived)' : ''}
              </Link>
            </span>
          ))}
          . If it is, archive this one.
        </InlineAlert>
      )}
      {returnTo !== null && (
        <InlineAlert
          tone={c.archived ? 'warning' : 'info'}
          title={
            c.archived
              ? 'Archived clients can’t be used on a new draft'
              : 'Use this client on your draft'
          }
          className="mb-4"
        >
          {c.archived ? (
            <Link className="underline" to={returnTo}>
              Back to your draft
            </Link>
          ) : (
            <Button asChild size="sm">
              <Link to={withClientId(returnTo, c.id)}>Back to your draft with {c.name}</Link>
            </Button>
          )}
        </InlineAlert>
      )}
      {editing === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      {c.archived && c.archiveReason !== null && (
        <InlineAlert tone="info" title="Archived" className="mb-4">
          Reason: {c.archiveReason}
        </InlineAlert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Details</CardTitle>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
            <dt className="text-muted-foreground">Legal name</dt>
            <dd className="min-w-0 break-words">{c.legalName ?? '—'}</dd>
            <dt className="text-muted-foreground">Country</dt>
            <dd>{c.country}</dd>
            <dt className="text-muted-foreground">Currency</dt>
            <dd>{c.defaultCurrency}</dd>
            <dt className="text-muted-foreground">Terms</dt>
            <dd>{c.defaultTermsDays} days</dd>
            <dt className="text-muted-foreground">Notes</dt>
            <dd className="min-w-0 break-words whitespace-pre-wrap">{c.notes ?? '—'}</dd>
            <dt className="text-muted-foreground">Updated</dt>
            <dd>{formatDateTime(c.updatedAt)}</dd>
          </dl>
        </Card>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Contacts ({contacts.length})</CardTitle>
            {canManage && !c.archived && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  open({ kind: 'contact' });
                }}
              >
                <Plus aria-hidden="true" />
                Add contact
              </Button>
            )}
          </div>
          {contacts.length === 0 ? (
            <div className="mt-3">
              <EmptyState title="No contacts yet" />
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-border">
              {contacts.map((p) => (
                <li key={p.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {p.name} {p.isPrimary && <StatusChip tone="info">Primary</StatusChip>}
                    </p>
                    <p className="text-caption text-muted-foreground break-all">
                      {[p.email, p.phone].filter((v) => v !== null).join(' · ') || '—'}
                    </p>
                  </div>
                  {canManage && !c.archived && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit contact ${p.name}`}
                        onClick={() => {
                          open({ kind: 'contact', contact: p });
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove contact ${p.name}`}
                        onClick={() => {
                          save(`Contact ${p.name} removed.`, () =>
                            send(`${base}/contacts/${p.id}/archive`, 'POST', {
                              expectedRevision: c.revision,
                            }),
                          );
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Addresses ({addresses.length})</CardTitle>
            {canManage && !c.archived && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  open({ kind: 'address' });
                }}
              >
                <Plus aria-hidden="true" />
                Add address
              </Button>
            )}
          </div>
          {addresses.length === 0 ? (
            <div className="mt-3">
              <EmptyState title="No addresses yet">
                A billing address is needed before invoicing this client.
              </EmptyState>
            </div>
          ) : (
            <ul className="mt-3 grid gap-3 sm:grid-cols-2">
              {addresses.map((a) => (
                <li key={a.id} className="rounded-[var(--radius-panel)] border border-border p-3">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {a.kind === 'BILLING' ? 'Billing' : 'Shipping'}
                    {a.isDefault && <StatusChip tone="info">Default</StatusChip>}
                  </p>
                  <address className="mt-1 not-italic break-words text-muted-foreground">
                    {[a.line1, a.line2, a.city, a.stateCode, a.postcode, a.country]
                      .filter((v) => v !== null && v !== '')
                      .join(', ')}
                  </address>
                  {canManage && !c.archived && (
                    <div className="mt-2 flex gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit ${a.kind.toLowerCase()} address ${a.line1}`}
                        onClick={() => {
                          open({ kind: 'address', address: a });
                        }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove ${a.kind.toLowerCase()} address ${a.line1}`}
                        onClick={() => {
                          save('Address removed.', () =>
                            send(`${base}/addresses/${a.id}/archive`, 'POST', {
                              expectedRevision: c.revision,
                            }),
                          );
                        }}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Dialog
        open={editing?.kind === 'client'}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
        title={`Edit ${c.name}`}
        description="Changes apply to new documents. Issued documents keep the details they were issued with."
      >
        <NoticeBanner notice={dialogError} />
        <ClientForm
          initial={c}
          submitLabel="Save changes"
          pending={action.pending}
          errors={errors}
          onSubmit={(fields: ClientFields) => {
            save('Client saved.', () =>
              send(base, 'PUT', { ...fields, expectedRevision: c.revision }),
            );
          }}
        />
      </Dialog>

      <ArchiveDialog
        open={editing?.kind === 'archive'}
        name={c.name}
        pending={action.pending}
        error={errors.reason}
        notice={dialogError}
        onClose={() => {
          setEditing(null);
        }}
        onArchive={(reason) => {
          save(`${c.name} archived.`, () =>
            send(`${base}/archive`, 'POST', { reason, expectedRevision: c.revision }),
          );
        }}
      />

      {editing?.kind === 'contact' && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          title={editing.contact === undefined ? 'Add contact' : `Edit ${editing.contact.name}`}
        >
          <NoticeBanner notice={dialogError} />
          <ContactForm
            initial={editing.contact}
            pending={action.pending}
            errors={errors}
            onSubmit={(body) => {
              const id = editing.contact?.id;
              save(id === undefined ? 'Contact added.' : 'Contact saved.', () =>
                send(
                  id === undefined ? `${base}/contacts` : `${base}/contacts/${id}`,
                  id === undefined ? 'POST' : 'PUT',
                  { ...body, expectedRevision: c.revision },
                ),
              );
            }}
          />
        </Dialog>
      )}

      {editing?.kind === 'address' && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          title={editing.address === undefined ? 'Add address' : 'Edit address'}
        >
          <NoticeBanner notice={dialogError} />
          <AddressForm
            initial={editing.address}
            defaultCountry={c.country}
            pending={action.pending}
            errors={errors}
            onSubmit={(body) => {
              const id = editing.address?.id;
              save(id === undefined ? 'Address added.' : 'Address saved.', () =>
                send(
                  id === undefined ? `${base}/addresses` : `${base}/addresses/${id}`,
                  id === undefined ? 'POST' : 'PUT',
                  { ...body, expectedRevision: c.revision },
                ),
              );
            }}
          />
        </Dialog>
      )}
    </>
  );
}

function ArchiveDialog(props: {
  open: boolean;
  name: string;
  pending: boolean;
  error: string | undefined;
  notice: ReturnType<ReturnType<typeof useAction>['errorNotice']>;
  onClose: () => void;
  onArchive: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Dialog
      open={props.open}
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      title={`Archive ${props.name}?`}
      description="They disappear from client lists and can’t be chosen for new documents. Existing documents are not changed. You can restore them later."
    >
      <NoticeBanner notice={props.notice} />
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(e: SubmitEvent) => {
          e.preventDefault();
          props.onArchive(reason.trim());
        }}
      >
        <FormField
          label="Reason"
          hint="Recorded in the activity log."
          required
          value={reason}
          error={props.error}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
        <Button
          type="submit"
          variant="destructive"
          pending={props.pending}
          disabled={reason.trim().length < 3}
        >
          Archive {props.name}
        </Button>
      </form>
    </Dialog>
  );
}

function ContactForm(props: {
  initial: Contact | undefined;
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (body: { name: string; email?: string; phone?: string; isPrimary: boolean }) => void;
}) {
  const [name, setName] = useState(props.initial?.name ?? '');
  const [email, setEmail] = useState(props.initial?.email ?? '');
  const [phone, setPhone] = useState(props.initial?.phone ?? '');
  const [primary, setPrimary] = useState(props.initial?.isPrimary ?? false);
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e: SubmitEvent) => {
        e.preventDefault();
        const em = optional(email);
        const ph = optional(phone);
        props.onSubmit({
          name: name.trim(),
          ...(em === undefined ? {} : { email: em }),
          ...(ph === undefined ? {} : { phone: ph }),
          isPrimary: primary,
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
      <FormField
        label="Email"
        type="email"
        value={email}
        error={props.errors.email}
        onChange={(e) => {
          setEmail(e.target.value);
        }}
      />
      <FormField
        label="Phone"
        type="tel"
        value={phone}
        error={props.errors.phone}
        onChange={(e) => {
          setPhone(e.target.value);
        }}
      />
      <CheckboxField
        label="Primary contact"
        hint="Invoices are addressed to the primary contact. Only one per client."
        checked={primary}
        onChange={(e) => {
          setPrimary(e.target.checked);
        }}
      />
      <Button type="submit" pending={props.pending} disabled={name.trim() === ''}>
        Save contact
      </Button>
    </form>
  );
}

function AddressForm(props: {
  initial: Address | undefined;
  defaultCountry: string;
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (body: {
    kind: 'BILLING' | 'SHIPPING';
    line1: string;
    line2?: string;
    city: string;
    stateCode?: string;
    postcode?: string;
    country: string;
    isDefault: boolean;
  }) => void;
}) {
  const i = props.initial;
  const [kind, setKind] = useState<'BILLING' | 'SHIPPING'>(i?.kind ?? 'BILLING');
  const [line1, setLine1] = useState(i?.line1 ?? '');
  const [line2, setLine2] = useState(i?.line2 ?? '');
  const [city, setCity] = useState(i?.city ?? '');
  const [state, setState] = useState(i?.stateCode ?? '');
  const [postcode, setPostcode] = useState(i?.postcode ?? '');
  const [country, setCountry] = useState(i?.country ?? props.defaultCountry);
  const [isDefault, setIsDefault] = useState(i?.isDefault ?? true);
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e: SubmitEvent) => {
        e.preventDefault();
        const l2 = optional(line2);
        const st = optional(state);
        const pc = optional(postcode);
        props.onSubmit({
          kind,
          line1: line1.trim(),
          ...(l2 === undefined ? {} : { line2: l2 }),
          city: city.trim(),
          ...(st === undefined ? {} : { stateCode: st }),
          ...(pc === undefined ? {} : { postcode: pc }),
          country: country.trim().toUpperCase(),
          isDefault,
        });
      }}
    >
      <SelectField
        label="Type"
        options={[
          { value: 'BILLING', label: 'Billing' },
          { value: 'SHIPPING', label: 'Shipping' },
        ]}
        value={kind}
        onChange={(e) => {
          setKind(e.target.value as 'BILLING' | 'SHIPPING');
        }}
      />
      <FormField
        label="Address line 1"
        required
        value={line1}
        error={props.errors.line1}
        onChange={(e) => {
          setLine1(e.target.value);
        }}
      />
      <FormField
        label="Address line 2"
        value={line2}
        error={props.errors.line2}
        onChange={(e) => {
          setLine2(e.target.value);
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="City"
          required
          value={city}
          error={props.errors.city}
          onChange={(e) => {
            setCity(e.target.value);
          }}
        />
        <FormField
          label="State code"
          hint="For India, the GST state code, e.g. 27"
          value={state}
          error={props.errors.stateCode}
          onChange={(e) => {
            setState(e.target.value);
          }}
        />
        <FormField
          label="Postcode"
          value={postcode}
          error={props.errors.postcode}
          onChange={(e) => {
            setPostcode(e.target.value);
          }}
        />
        <FormField
          label="Country code"
          required
          maxLength={2}
          value={country}
          error={props.errors.country}
          onChange={(e) => {
            setCountry(e.target.value.toUpperCase());
          }}
        />
      </div>
      <CheckboxField
        label={`Default ${kind === 'BILLING' ? 'billing' : 'shipping'} address`}
        checked={isDefault}
        onChange={(e) => {
          setIsDefault(e.target.checked);
        }}
      />
      <Button
        type="submit"
        pending={props.pending}
        disabled={line1.trim() === '' || city.trim() === ''}
      >
        Save address
      </Button>
    </form>
  );
}
