import {
  INVOICE_MODES,
  InvoiceDraft,
  MAX_INVOICE_LINES,
  type Service,
  dataEnvelope,
} from '@billing/validation';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { z } from 'zod';
import { ClientPicker, ServicePicker } from '../../components/pickers/record-pickers.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { CheckboxField } from '../../components/ui/checkbox-field.js';
import { Dialog } from '../../components/ui/dialog.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { TextareaField } from '../../components/ui/textarea-field.js';
import { ApiRequestError } from '../../lib/api.js';
import { describeError } from '../../lib/errors.js';
import { useApi } from '../../lib/use-api.js';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { useCurrencies } from '../clients/client-form.js';
import {
  type Invoice,
  StatusChips,
  Totals,
  useInvoice,
  useInvoiceOptions,
} from './invoice-shared.js';

type ServiceDto = z.infer<typeof Service>;
type Mode = (typeof INVOICE_MODES)[number];

/** Editable form state; never persisted in the browser (SR-04.2). */
interface LineForm {
  key: string;
  id?: string;
  serviceId?: string;
  description: string;
  quantity: string;
  unitPrice: string;
  unit?: string;
  sacHsn?: string;
  taxProfileId: string;
  discountPercent: string;
}
interface Form {
  clientId?: string;
  clientName?: string;
  registrationId: string;
  mode: string;
  currency: string;
  issueDate: string;
  dueDate: string;
  placeOfSupply: string;
  reverseCharge: boolean;
  reference: string;
  notes: string;
  discountKind: '' | 'PERCENT' | 'AMOUNT';
  discountValue: string;
  bankAccountId: string;
  exportAuthorizationId: string;
  reportingRateId: string;
  statutoryRateId: string;
  declaration: string;
  serviceClassification: string;
  recipientOutsideIndia: boolean;
  paymentInForeignExchange: boolean;
  lines: LineForm[];
}

let keySeq = 0;
const newKey = () => `line-${String((keySeq += 1))}`;

export function formFromInvoice(d: Invoice): Form {
  const e = d.exportEligibility ?? {};
  return {
    ...(d.client === null ? {} : { clientId: d.client.id, clientName: d.client.name }),
    registrationId: d.registrationId ?? '',
    mode: d.mode ?? '',
    currency: d.currency ?? '',
    issueDate: d.issueDate ?? '',
    dueDate: d.dueDate ?? '',
    placeOfSupply: d.placeOfSupply ?? '',
    reverseCharge: d.reverseCharge ?? false,
    reference: d.reference ?? '',
    notes: d.notes ?? '',
    discountKind: d.documentDiscount?.kind ?? '',
    discountValue: d.documentDiscount?.value ?? '',
    bankAccountId: d.bankAccountId ?? '',
    exportAuthorizationId: d.exportAuthorizationId ?? '',
    reportingRateId: d.reportingRateId ?? '',
    statutoryRateId: d.statutoryRateId ?? '',
    declaration: d.declaration ?? '',
    serviceClassification:
      typeof e.serviceClassification === 'string' ? e.serviceClassification : '',
    recipientOutsideIndia: e.recipientOutsideIndia === true,
    paymentInForeignExchange: e.paymentInForeignExchange === true,
    lines: d.lines.map((l) => ({
      key: l.id,
      id: l.id,
      ...(l.serviceId === null ? {} : { serviceId: l.serviceId }),
      description: l.description ?? '',
      quantity: l.quantity ?? '',
      unitPrice: l.unitPrice ?? '',
      ...(l.unit === null ? {} : { unit: l.unit }),
      ...(l.sacHsn === null ? {} : { sacHsn: l.sacHsn }),
      taxProfileId: l.taxProfileId ?? '',
      discountPercent: l.discount?.kind === 'PERCENT' ? l.discount.value : '',
    })),
  };
}

const opt = (v: string) => (v.trim() === '' ? undefined : v.trim());

/** The whole-draft body for PUT/POST (empty fields omitted = cleared). */
export function bodyFromForm(f: Form): Record<string, unknown> {
  const eligibility: Record<string, string | boolean> = {};
  if (f.serviceClassification.trim() !== '')
    eligibility.serviceClassification = f.serviceClassification.trim();
  if (f.recipientOutsideIndia) eligibility.recipientOutsideIndia = true;
  if (f.paymentInForeignExchange) eligibility.paymentInForeignExchange = true;
  const body: Record<string, unknown> = {
    clientId: f.clientId,
    registrationId: opt(f.registrationId),
    mode: opt(f.mode),
    currency: opt(f.currency),
    issueDate: opt(f.issueDate),
    dueDate: opt(f.dueDate),
    placeOfSupply: opt(f.placeOfSupply),
    reverseCharge: f.reverseCharge ? true : undefined,
    reference: opt(f.reference),
    notes: opt(f.notes),
    documentDiscount:
      f.discountKind !== '' && f.discountValue.trim() !== ''
        ? { kind: f.discountKind, value: f.discountValue.trim() }
        : undefined,
    bankAccountId: opt(f.bankAccountId),
    exportAuthorizationId: opt(f.exportAuthorizationId),
    reportingRateId: opt(f.reportingRateId),
    statutoryRateId: opt(f.statutoryRateId),
    declaration: opt(f.declaration),
    exportEligibility: Object.keys(eligibility).length === 0 ? undefined : eligibility,
    lines: f.lines.map((l) => {
      const line: Record<string, unknown> = {
        id: l.id,
        serviceId: l.serviceId,
        description: opt(l.description),
        quantity: opt(l.quantity),
        unitPrice: opt(l.unitPrice),
        unit: l.unit,
        sacHsn: l.sacHsn,
        taxProfileId: opt(l.taxProfileId),
        discount:
          l.discountPercent.trim() === ''
            ? undefined
            : { kind: 'PERCENT', value: l.discountPercent.trim() },
      };
      return Object.fromEntries(Object.entries(line).filter(([, v]) => v !== undefined));
    }),
  };
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

/** S-08 /invoices/new: creates the draft once (idempotent), then opens the editor. */
export function NewInvoicePage() {
  const call = useApi();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [key] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<unknown>(null);
  const clientId = params.get('clientId');
  useEffect(() => {
    let active = true;
    call('/invoices', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: clientId === null ? {} : { clientId },
      schema: dataEnvelope(InvoiceDraft),
    }).then(
      (res) => {
        if (active) void navigate(`/invoices/${res.data.id}/edit`, { replace: true });
      },
      (e: unknown) => {
        if (active) setError(e);
      },
    );
    return () => {
      active = false;
    };
  }, [call, key, clientId, navigate]);
  return (
    <>
      <PageHeader title="New invoice" meta={<ScreenMeta id="S-08">Creating a draft…</ScreenMeta>} />
      {error === null ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <InlineAlert tone="error" title="The draft could not be created">
          {describeError(error)}
        </InlineAlert>
      )}
    </>
  );
}

type SaveState = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'error';
const SAVE_LABELS: Record<SaveState, string> = {
  saved: 'All changes saved',
  unsaved: 'Unsaved changes',
  saving: 'Saving…',
  conflict: 'Not saved: someone else changed this draft',
  error: 'Not saved',
};
const AUTOSAVE_MS = 1200;

/** S-08 Edit invoice (IMP-15; SR-04): autosave with revisions, server totals, recovery. */
export function InvoiceEditorPage() {
  const { invoiceId = '' } = useParams();
  const invoice = useInvoice(invoiceId);
  const header = (
    <PageHeader
      title="Edit invoice"
      meta={<ScreenMeta id="S-08">Draft editor with autosave.</ScreenMeta>}
    />
  );
  if (invoice.isPending)
    return (
      <>
        {header}
        <Skeleton className="h-96 w-full" />
      </>
    );
  if (invoice.isError)
    return (
      <>
        {header}
        <InlineAlert tone="error" title="This invoice could not be loaded">
          {describeError(invoice.error)}
        </InlineAlert>
      </>
    );
  if (invoice.data.state !== 'DRAFT')
    return (
      <>
        <PageHeader
          title="Edit invoice"
          meta={<ScreenMeta id="S-08">Only drafts can be edited.</ScreenMeta>}
        />
        <InlineAlert tone="info" title="This invoice is no longer a draft">
          <Link className="underline" to={`/invoices/${invoiceId}`}>
            Open it
          </Link>
        </InlineAlert>
      </>
    );
  return <Editor key={invoiceId} initial={invoice.data} />;
}

function Editor(props: { initial: Invoice }) {
  const call = useApi();
  const { session } = useSession();
  const can = (p: string) => hasPermission(session, p);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const options = useInvoiceOptions();
  const currencies = useCurrencies();
  const [server, setServer] = useState<Invoice>(props.initial);
  // Return-to-draft context: a client created elsewhere comes back as ?clientId=.
  const [returnedClient] = useState(() => params.get('clientId'));
  const [form, setForm] = useState<Form>(() => {
    const f = formFromInvoice(props.initial);
    return returnedClient === null
      ? f
      : { ...f, clientId: returnedClient, clientName: 'Selected client' };
  });
  const [saveState, setSaveState] = useState<SaveState>(
    returnedClient === null ? 'saved' : 'unsaved',
  );
  const [saveError, setSaveError] = useState<unknown>(null);
  const [latestRevision, setLatestRevision] = useState<number | null>(null);
  const [addingService, setAddingService] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const revision = useRef(props.initial.revision);
  const edits = useRef(0); // bumps on every local change
  const inFlight = useRef(false);

  const change = useCallback((fn: (f: Form) => Form) => {
    edits.current += 1;
    setForm(fn);
    setSaveState('unsaved');
  }, []);

  useEffect(() => {
    if (params.get('clientId') === null) return;
    const next = new URLSearchParams(params);
    next.delete('clientId');
    setParams(next, { replace: true });
  }, [params, setParams]);

  const save = useCallback(
    async (overRevision?: number) => {
      if (inFlight.current) return;
      inFlight.current = true;
      const startedAt = edits.current;
      setSaveState('saving');
      try {
        const res = await call(`/invoices/${props.initial.id}`, {
          method: 'PUT',
          body: { ...bodyFromForm(form), expectedRevision: overRevision ?? revision.current },
          schema: dataEnvelope(InvoiceDraft),
        });
        revision.current = res.data.revision;
        setServer(res.data);
        setLatestRevision(null);
        setSaveError(null);
        queryClient.setQueryData(['invoices', 'detail', props.initial.id], res.data);
        if (edits.current === startedAt) {
          // No edits while saving: adopt the server copy (defaults, line ids).
          setForm(formFromInvoice(res.data));
          setSaveState('saved');
        } else {
          // Keep newer edits; just learn the ids of new lines.
          setForm((f) => ({
            ...f,
            lines: f.lines.map((l, i) =>
              l.id === undefined && res.data.lines[i] !== undefined
                ? { ...l, id: res.data.lines[i].id }
                : l,
            ),
          }));
          setSaveState('unsaved');
        }
      } catch (error) {
        setSaveError(error);
        if (error instanceof ApiRequestError && error.code === 'REVISION_CONFLICT') {
          setLatestRevision(error.latestRevision ?? null);
          setSaveState('conflict');
        } else setSaveState('error');
      } finally {
        inFlight.current = false;
      }
    },
    [call, form, props.initial.id, queryClient],
  );

  // Autosave shortly after the last change.
  useEffect(() => {
    if (saveState !== 'unsaved') return;
    const t = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => {
      clearTimeout(t);
    };
  }, [form, saveState, save]);

  // Warn before leaving with unsaved work (nothing is kept in the browser).
  useEffect(() => {
    if (saveState === 'saved') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [saveState]);

  const reloadTheirs = async () => {
    const fresh = (
      await call(`/invoices/${props.initial.id}`, { schema: dataEnvelope(InvoiceDraft) })
    ).data;
    queryClient.setQueryData(['invoices', 'detail', props.initial.id], fresh);
    revision.current = fresh.revision;
    setServer(fresh);
    setForm(formFromInvoice(fresh));
    setSaveState('saved');
    setSaveError(null);
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      await call(`/invoices/${props.initial.id}/submit`, {
        method: 'POST',
        body: { expectedRevision: revision.current },
        schema: dataEnvelope(InvoiceDraft),
      });
      await queryClient.invalidateQueries({ queryKey: ['invoices'] });
      void navigate(`/invoices/${props.initial.id}`);
    } catch (e) {
      setSubmitError(e);
    } finally {
      setSubmitting(false);
    }
  };

  const setLine = (key: string, patch: Partial<LineForm>) => {
    change((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
  };
  const moveLine = (index: number, by: -1 | 1) => {
    change((f) => {
      const lines = [...f.lines];
      const [l] = lines.splice(index, 1);
      if (l !== undefined) lines.splice(index + by, 0, l);
      return { ...f, lines };
    });
  };
  const addService = (s: ServiceDto) => {
    change((f) => ({
      ...f,
      lines: [
        ...f.lines,
        {
          key: newKey(),
          serviceId: s.id,
          description: s.description === '' ? s.name : s.description,
          quantity: '1',
          unitPrice: s.defaultPrice,
          unit: s.unit,
          ...(s.sacHsn === null ? {} : { sacHsn: s.sacHsn }),
          taxProfileId: '',
          discountPercent: '',
        },
      ],
    }));
    setAddingService(false);
  };

  const o = options.data;
  const issuesByPath = new Map(server.issues.map((i) => [i.path, i.message]));
  const fieldIssue = (path: string) => (saveState === 'saved' ? issuesByPath.get(path) : undefined);
  const full = form.lines.length >= MAX_INVOICE_LINES;
  const international = form.mode === 'INTERNATIONAL';
  const foreign = form.currency !== '' && form.currency !== 'INR';
  const rates = (purpose: string) =>
    (o?.exchangeRates ?? [])
      .filter((r) => r.purpose === purpose && r.fromCurrency === form.currency)
      .map((r) => ({
        value: r.id,
        label: `${r.rate} ${r.toCurrency} per ${r.fromCurrency} · ${r.rateDate} · ${r.source}`,
      }));

  return (
    <>
      <PageHeader
        title="Edit invoice"
        meta={
          <span className="flex flex-wrap items-center gap-3">
            <ScreenMeta id="S-08">Draft revision {server.revision}</ScreenMeta>
            <StatusChips invoice={server} />
          </span>
        }
        action={
          <Button
            onClick={() => void submit()}
            pending={submitting}
            disabled={saveState !== 'saved' || server.issues.length > 0}
          >
            {can('document.approveown') ? 'Approve invoice' : 'Submit for approval'}
          </Button>
        }
      />
      <div role="status" aria-live="polite" className="mb-3 text-caption text-muted-foreground">
        {SAVE_LABELS[saveState]}
      </div>
      {saveState === 'conflict' && (
        <InlineAlert
          tone="warning"
          title="Someone else saved this draft while you were editing"
          className="mb-4"
        >
          Your changes are still on this page.{' '}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => void reloadTheirs()}>
              Load their version (discard mine)
            </Button>
            <Button size="sm" onClick={() => void save(latestRevision ?? undefined)}>
              Keep mine and save over it
            </Button>
          </span>
        </InlineAlert>
      )}
      {saveState === 'error' && (
        <InlineAlert tone="error" title="Your latest changes were not saved" className="mb-4">
          {describeError(saveError)}{' '}
          <Button size="sm" variant="secondary" onClick={() => void save()}>
            Try again
          </Button>
        </InlineAlert>
      )}
      {submitError !== null && (
        <InlineAlert tone="error" title="The draft can't be submitted yet" className="mb-4">
          {describeError(submitError)}
        </InlineAlert>
      )}

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <div className="grid min-w-0 gap-6">
          <Card>
            <CardTitle>Client and dates</CardTitle>
            <div className="mt-3 grid gap-4">
              {form.clientId === undefined ? (
                <ClientPicker
                  selected={null}
                  returnTo={location.pathname}
                  onSelect={(c) => {
                    if (c !== null) change((f) => ({ ...f, clientId: c.id, clientName: c.name }));
                  }}
                />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-input-border p-3">
                  <span>
                    <span className="block text-caption text-muted-foreground">Client</span>
                    <span className="font-medium">
                      {server.client?.id === form.clientId ? server.client.name : form.clientName}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      change((f) => {
                        const { clientId: _c, clientName: _n, ...rest } = f;
                        return rest;
                      });
                    }}
                  >
                    Change client
                  </Button>
                </div>
              )}
              {fieldIssue('clientId') !== undefined && (
                <p className="text-caption text-destructive">{fieldIssue('clientId')}</p>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  label="Invoice date"
                  type="date"
                  value={form.issueDate}
                  error={fieldIssue('issueDate')}
                  onChange={(e) => {
                    change((f) => ({ ...f, issueDate: e.target.value }));
                  }}
                />
                <FormField
                  label="Due date"
                  type="date"
                  value={form.dueDate}
                  error={fieldIssue('dueDate')}
                  onChange={(e) => {
                    change((f) => ({ ...f, dueDate: e.target.value }));
                  }}
                />
                <SelectField
                  label="Tax mode"
                  value={form.mode}
                  options={[
                    { value: '', label: 'Choose…' },
                    ...INVOICE_MODES.map((m: Mode) => ({
                      value: m,
                      label: m === 'GST' ? 'GST' : m === 'NON_GST' ? 'Non-GST' : 'International',
                    })),
                  ]}
                  onChange={(e) => {
                    change((f) => ({ ...f, mode: e.target.value }));
                  }}
                />
                <SelectField
                  label="Currency"
                  value={form.currency}
                  options={[
                    { value: '', label: 'Choose…' },
                    ...(currencies.data ?? []).map((c) => ({ value: c.code, label: c.code })),
                  ]}
                  onChange={(e) => {
                    change((f) => ({ ...f, currency: e.target.value }));
                  }}
                />
                <FormField
                  label="Place of supply"
                  hint="GST state code, e.g. 27, or OUTSIDE_INDIA"
                  value={form.placeOfSupply}
                  error={fieldIssue('placeOfSupply')}
                  onChange={(e) => {
                    change((f) => ({ ...f, placeOfSupply: e.target.value.toUpperCase() }));
                  }}
                />
                {
                  <ChoiceField
                    label="Registration"
                    empty="Choose…"
                    value={form.registrationId}
                    items={(o?.registrations ?? []).map((r) => ({
                      value: r.id,
                      label: `${r.label}${r.gstin === null ? '' : ` · ${r.gstin}`}`,
                    }))}
                    onChange={(v) => {
                      change((f) => ({ ...f, registrationId: v }));
                    }}
                  />
                }
              </div>
              <CheckboxField
                label="Reverse charge"
                checked={form.reverseCharge}
                onChange={(e) => {
                  change((f) => ({ ...f, reverseCharge: e.target.checked }));
                }}
              />
            </div>
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>
                Lines ({form.lines.length}/{MAX_INVOICE_LINES})
              </CardTitle>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={full}
                  onClick={() => {
                    setAddingService(true);
                  }}
                >
                  <Plus aria-hidden="true" />
                  Add service
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={full}
                  onClick={() => {
                    change((f) => ({
                      ...f,
                      lines: [
                        ...f.lines,
                        {
                          key: newKey(),
                          description: '',
                          quantity: '1',
                          unitPrice: '',
                          taxProfileId: '',
                          discountPercent: '',
                        },
                      ],
                    }));
                  }}
                >
                  <Plus aria-hidden="true" />
                  Add line
                </Button>
              </div>
            </div>
            {fieldIssue('lines') !== undefined && (
              <p className="mt-2 text-caption text-destructive">{fieldIssue('lines')}</p>
            )}
            <ol className="mt-3 grid min-w-0 gap-3">
              {form.lines.map((l, i) => {
                const p = `lines.${String(i)}`;
                return (
                  <li
                    key={l.key}
                    className="rounded-[var(--radius-panel)] border border-border p-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-caption font-medium text-muted-foreground">
                        Line {i + 1}
                      </span>
                      <span className="flex gap-1">
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Move line ${String(i + 1)} up`}
                          disabled={i === 0}
                          onClick={() => {
                            moveLine(i, -1);
                          }}
                        >
                          <ArrowUp aria-hidden="true" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Move line ${String(i + 1)} down`}
                          disabled={i === form.lines.length - 1}
                          onClick={() => {
                            moveLine(i, 1);
                          }}
                        >
                          <ArrowDown aria-hidden="true" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Remove line ${String(i + 1)}`}
                          onClick={() => {
                            change((f) => ({
                              ...f,
                              lines: f.lines.filter((x) => x.key !== l.key),
                            }));
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </span>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-6">
                      <FormField
                        className="sm:col-span-6"
                        label="Description"
                        value={l.description}
                        error={fieldIssue(`${p}.description`)}
                        onChange={(e) => {
                          setLine(l.key, { description: e.target.value });
                        }}
                      />
                      <FormField
                        className="sm:col-span-1"
                        label="Qty"
                        inputMode="decimal"
                        value={l.quantity}
                        error={fieldIssue(`${p}.quantity`)}
                        onChange={(e) => {
                          setLine(l.key, { quantity: e.target.value });
                        }}
                      />
                      <FormField
                        className="sm:col-span-2"
                        label="Price"
                        inputMode="decimal"
                        value={l.unitPrice}
                        error={fieldIssue(`${p}.unitPrice`) ?? fieldIssue(`${p}.currency`)}
                        onChange={(e) => {
                          setLine(l.key, { unitPrice: e.target.value });
                        }}
                      />
                      <FormField
                        className="sm:col-span-1"
                        label="Disc. %"
                        inputMode="decimal"
                        value={l.discountPercent}
                        error={fieldIssue(`${p}.discount.value`)}
                        onChange={(e) => {
                          setLine(l.key, { discountPercent: e.target.value });
                        }}
                      />
                      <div className="sm:col-span-2">
                        <SelectField
                          label="Tax rule"
                          value={l.taxProfileId}
                          options={[
                            {
                              value: '',
                              label: l.serviceId === undefined ? 'Choose…' : 'From the service',
                            },
                            ...(o?.taxRules ?? []).map((r) => ({
                              value: r.id,
                              label: `${r.key} (${r.summary})`,
                            })),
                          ]}
                          onChange={(e) => {
                            setLine(l.key, { taxProfileId: e.target.value });
                          }}
                        />
                        {fieldIssue(`${p}.taxProfileId`) !== undefined && (
                          <p className="mt-1 text-caption text-destructive">
                            {fieldIssue(`${p}.taxProfileId`)}
                          </p>
                        )}
                      </div>
                    </div>
                    {server.lines[i] !== undefined &&
                      server.lines[i].lineTotal !== null &&
                      saveState === 'saved' && (
                        <p className="mt-2 text-right text-caption text-muted-foreground tabular-nums">
                          Line total {server.lines[i].lineTotal} {server.currency}
                        </p>
                      )}
                  </li>
                );
              })}
            </ol>
          </Card>

          <Card>
            <CardTitle>Discount, payment and notes</CardTitle>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <SelectField
                label="Invoice discount"
                value={form.discountKind}
                options={[
                  { value: '', label: 'None' },
                  { value: 'PERCENT', label: 'Percent' },
                  { value: 'AMOUNT', label: 'Amount' },
                ]}
                onChange={(e) => {
                  change((f) => ({ ...f, discountKind: e.target.value as Form['discountKind'] }));
                }}
              />
              <FormField
                label="Discount value"
                inputMode="decimal"
                value={form.discountValue}
                disabled={form.discountKind === ''}
                error={fieldIssue('documentDiscount.value')}
                onChange={(e) => {
                  change((f) => ({ ...f, discountValue: e.target.value }));
                }}
              />
              {
                <ChoiceField
                  label="Bank account"
                  value={form.bankAccountId}
                  items={(o?.bankAccounts ?? []).map((b) => ({
                    value: b.id,
                    label: `${b.label} · ${b.maskedAccount} · ${b.currency}`,
                  }))}
                  onChange={(v) => {
                    change((f) => ({ ...f, bankAccountId: v }));
                  }}
                />
              }
              <FormField
                label="Reference (PO number)"
                value={form.reference}
                onChange={(e) => {
                  change((f) => ({ ...f, reference: e.target.value }));
                }}
              />
            </div>
            <TextareaField
              className="mt-4"
              label="Notes"
              value={form.notes}
              onChange={(e) => {
                change((f) => ({ ...f, notes: e.target.value }));
              }}
            />
          </Card>

          {(international || foreign) && (
            <Card>
              <CardTitle>Export and exchange rates</CardTitle>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                {foreign && (
                  <ChoiceField
                    label="Reporting rate"
                    empty="Choose…"
                    value={form.reportingRateId}
                    items={rates('REPORTING')}
                    onChange={(v) => {
                      change((f) => ({ ...f, reportingRateId: v }));
                    }}
                  />
                )}
                {foreign && (
                  <ChoiceField
                    label="Statutory (GST) rate"
                    empty="Choose…"
                    value={form.statutoryRateId}
                    items={rates('STATUTORY')}
                    onChange={(v) => {
                      change((f) => ({ ...f, statutoryRateId: v }));
                    }}
                  />
                )}
                {international && (
                  <ChoiceField
                    label="LUT / bond"
                    value={form.exportAuthorizationId}
                    items={(o?.exportAuthorizations ?? []).map((a) => ({
                      value: a.id,
                      label: `${a.kind} ${a.reference} (${a.validFrom} to ${a.validTo})`,
                    }))}
                    onChange={(v) => {
                      change((f) => ({ ...f, exportAuthorizationId: v }));
                    }}
                  />
                )}
                {international && (
                  <FormField
                    label="Service classification"
                    value={form.serviceClassification}
                    error={fieldIssue('exportEligibility')}
                    onChange={(e) => {
                      change((f) => ({ ...f, serviceClassification: e.target.value }));
                    }}
                  />
                )}
              </div>
              {international && (
                <div className="mt-4 grid gap-3">
                  <CheckboxField
                    label="Recipient is located outside India"
                    checked={form.recipientOutsideIndia}
                    onChange={(e) => {
                      change((f) => ({ ...f, recipientOutsideIndia: e.target.checked }));
                    }}
                  />
                  <CheckboxField
                    label="Payment will be received in foreign exchange"
                    checked={form.paymentInForeignExchange}
                    onChange={(e) => {
                      change((f) => ({ ...f, paymentInForeignExchange: e.target.checked }));
                    }}
                  />
                  <TextareaField
                    label="Export declaration (printed on the invoice)"
                    value={form.declaration}
                    error={fieldIssue('declaration')}
                    onChange={(e) => {
                      change((f) => ({ ...f, declaration: e.target.value }));
                    }}
                  />
                </div>
              )}
            </Card>
          )}
        </div>

        <aside aria-label="Preview" className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <Card>
            <CardTitle>Preview</CardTitle>
            <p className="mt-1 text-caption text-muted-foreground">
              {saveState === 'saved'
                ? 'Totals calculated by the server.'
                : 'Totals update after saving…'}
            </p>
            <div aria-busy={saveState === 'saving'}>
              <Totals invoice={server} />
            </div>
            {server.issues.length > 0 && saveState === 'saved' && (
              <InlineAlert tone="info" title="Before you can submit" className="mt-4">
                <ul className="list-disc pl-5">
                  {server.issues.map((i) => (
                    <li key={`${i.path}-${i.code}`}>{i.message}</li>
                  ))}
                </ul>
              </InlineAlert>
            )}
          </Card>
        </aside>
      </div>

      <Dialog open={addingService} onOpenChange={setAddingService} title="Add a service">
        <ServicePicker
          selected={null}
          onSelect={(s) => {
            if (s !== null) addService(s);
          }}
        />
      </Dialog>
    </>
  );
}

/** A select with an empty choice (label above, keyboard friendly). */
function ChoiceField(props: {
  label: string;
  value: string;
  items: readonly { value: string; label: string }[];
  empty?: string;
  onChange: (value: string) => void;
}) {
  return (
    <SelectField
      label={props.label}
      value={props.value}
      options={[{ value: '', label: props.empty ?? 'None' }, ...props.items]}
      onChange={(e) => {
        props.onChange(e.target.value);
      }}
    />
  );
}
