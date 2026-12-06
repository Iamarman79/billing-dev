import { Quote, QuoteSummary, dataEnvelope, listEnvelope } from '@billing/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { ClientPicker } from '../../components/pickers/record-pickers.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { Dialog } from '../../components/ui/dialog.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { StatusChip, type StatusTone } from '../../components/ui/status-chip.js';
import { TextareaField } from '../../components/ui/textarea-field.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { formatDate, formatMoney, todayInIndia } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { ReasonDialog } from '../invoices/invoice-detail-page.js';
import { useInvoiceOptions } from '../invoices/invoice-shared.js';

/**
 * S-06 quotations (IMP-29; SR-11; WF-08): draft → share (numbered, frozen) → record the
 * client's acceptance of the exact revision → convert once to a draft invoice. Changing a
 * shared quote starts a new revision and voids any acceptance.
 */
type QuoteDto = z.output<typeof Quote>;
type State = QuoteDto['state'];
const STATE: Record<State, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  SHARED: { label: 'Shared', tone: 'info' },
  ACCEPTED: { label: 'Accepted', tone: 'success' },
  CONVERTED: { label: 'Converted', tone: 'success' },
  DECLINED: { label: 'Declined', tone: 'error' },
  EXPIRED: { label: 'Expired', tone: 'attention' },
};

export function QuotesPage() {
  const call = useApi();
  const list = useQuery({
    queryKey: ['quotations', 'list'],
    queryFn: async () => (await call('/quotations', { schema: listEnvelope(QuoteSummary) })).data,
  });
  return (
    <>
      <PageHeader
        title="Quotations"
        meta={
          <ScreenMeta id="S-06">
            Quotes by status and validity. Accepted quotes convert once to a draft invoice.
          </ScreenMeta>
        }
        action={
          <Button asChild>
            <Link to="/quotations/new">
              <Plus aria-hidden="true" />
              New quotation
            </Link>
          </Button>
        }
      />
      {list.isPending && <Skeleton className="h-40 w-full" />}
      {list.isError && (
        <InlineAlert tone="error" title="Quotations could not be loaded">
          {describeError(list.error)}
        </InlineAlert>
      )}
      {list.isSuccess && list.data.length === 0 && <EmptyState title="No quotations yet" />}
      {list.isSuccess && list.data.length > 0 && (
        <section aria-label="Quotations table" className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left">
            <thead className="text-label text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">Quotation</th>
                <th className="py-2 pr-3 font-medium">Client</th>
                <th className="py-2 pr-3 font-medium">Valid until</th>
                <th className="py-2 pr-3 text-right font-medium">Total</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((q) => (
                <tr key={q.id} className="border-t border-border">
                  <td className="py-2 pr-3">
                    <Link
                      className="text-primary underline underline-offset-2"
                      to={`/quotations/${q.id}`}
                    >
                      {q.number ?? 'Draft'}
                    </Link>{' '}
                    <span className="text-caption text-muted-foreground">rev {q.revision}</span>
                  </td>
                  <td className="py-2 pr-3">{q.clientName}</td>
                  <td className="py-2 pr-3">{formatDate(q.validUntil)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {q.total === null ? '—' : formatMoney(q.total, q.currency)}
                  </td>
                  <td className="py-2">
                    <StatusChip tone={STATE[q.state].tone}>{STATE[q.state].label}</StatusChip>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

interface Line {
  description: string;
  quantity: string;
  unitPrice: string;
  taxProfileId: string;
}
interface Form {
  client: { id: string; name: string } | null;
  registrationId: string;
  quoteDate: string;
  validUntil: string;
  currency: string;
  notes: string;
  lines: Line[];
}
const plusDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const emptyLine = (): Line => ({ description: '', quantity: '1', unitPrice: '', taxProfileId: '' });

function formOf(q: QuoteDto): Form {
  return {
    client: q.client,
    registrationId: q.registrationId,
    quoteDate: q.quoteDate,
    validUntil: q.validUntil,
    currency: q.currency,
    notes: q.notes ?? '',
    lines: q.lines.map((l) => ({
      description: l.description ?? '',
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxProfileId: l.taxProfileId ?? '',
    })),
  };
}

/** New quotation, or a change to an existing one (a shared one gets a new revision). */
function QuoteForm(props: { existing?: QuoteDto }) {
  const call = useApi();
  const navigate = useNavigate();
  const options = useInvoiceOptions();
  const action = useAction({ invalidate: [['quotations']] });
  const today = todayInIndia();
  const [form, setForm] = useState<Form>(
    props.existing === undefined
      ? {
          client: null,
          registrationId: '',
          quoteDate: today,
          validUntil: plusDays(today, 30),
          currency: 'INR',
          notes: '',
          lines: [emptyLine()],
        }
      : formOf(props.existing),
  );
  const errors = fieldErrors(action.error);
  const registrations = options.data?.registrations ?? [];
  const rules = options.data?.taxRules ?? [];
  const regValue = form.registrationId === '' ? (registrations[0]?.id ?? '') : form.registrationId;
  const setLine = (i: number, next: Partial<Line>) => {
    setForm({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, ...next } : l)) });
  };
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void action.run(async () => {
      const body = {
        clientId: form.client?.id ?? '',
        registrationId: regValue,
        quoteDate: form.quoteDate,
        validUntil: form.validUntil,
        currency: form.currency,
        ...(form.notes.trim() === '' ? {} : { notes: form.notes.trim() }),
        lines: form.lines.map((l) => ({
          ...(l.description.trim() === '' ? {} : { description: l.description.trim() }),
          quantity: l.quantity.trim(),
          unitPrice: l.unitPrice.trim(),
          ...(l.taxProfileId === '' ? {} : { taxProfileId: l.taxProfileId }),
        })),
      };
      const res =
        props.existing === undefined
          ? await call('/quotations', {
              method: 'POST',
              headers: { 'Idempotency-Key': crypto.randomUUID() },
              body,
              schema: dataEnvelope(Quote),
            })
          : await call(`/quotations/${props.existing.id}`, {
              method: 'PATCH',
              body: { ...body, expectedRevision: props.existing.revision },
              schema: dataEnvelope(Quote),
            });
      void navigate(`/quotations/${res.data.id}`);
      return 'Quotation saved.';
    });
  };
  const revising = props.existing !== undefined && props.existing.state !== 'DRAFT';
  return (
    <form onSubmit={submit} className="grid gap-6" noValidate>
      <NoticeBanner notice={action.errorNotice()} />
      {revising && (
        <InlineAlert tone="info" title="This creates a new revision">
          The shared revision stays on record. Any acceptance is cleared: the client must accept the
          new revision.
        </InlineAlert>
      )}
      <Card className="min-w-0">
        <CardTitle>Quotation</CardTitle>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          {form.client === null ? (
            <ClientPicker
              selected={null}
              onSelect={(c) => {
                if (c === null) return;
                setForm({
                  ...form,
                  client: { id: c.id, name: c.name },
                  currency: c.defaultCurrency,
                });
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-input-border p-3">
              <span className="font-medium">{form.client.name}</span>
              {props.existing === undefined && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setForm({ ...form, client: null });
                  }}
                >
                  Change client
                </Button>
              )}
            </div>
          )}
          <SelectField
            label="Registration"
            value={regValue}
            onChange={(e) => {
              setForm({ ...form, registrationId: e.target.value });
            }}
            options={registrations.map((r) => ({ value: r.id, label: r.label }))}
          />
          <FormField
            label="Quote date"
            type="date"
            value={form.quoteDate}
            error={errors.quoteDate}
            onChange={(e) => {
              setForm({ ...form, quoteDate: e.target.value });
            }}
          />
          <FormField
            label="Valid until"
            type="date"
            value={form.validUntil}
            error={errors.validUntil}
            onChange={(e) => {
              setForm({ ...form, validUntil: e.target.value });
            }}
          />
        </div>
        {errors.clientId !== undefined && (
          <p className="mt-2 text-destructive">{errors.clientId}</p>
        )}
      </Card>
      <Card className="min-w-0">
        <CardTitle>Lines</CardTitle>
        <p className="mt-1 text-caption text-muted-foreground">
          Tax shown on a quotation is an estimate; it is checked again when the invoice is issued.
        </p>
        <ul className="mt-3 grid gap-3">
          {form.lines.map((l, i) => (
            <li
              key={i}
              className="grid gap-2 rounded-[var(--radius-control)] border border-border p-3 md:grid-cols-[1fr_7rem_9rem_14rem_auto] md:items-end"
            >
              <FormField
                label="Description"
                value={l.description}
                error={errors[`lines.${String(i)}.description`]}
                onChange={(e) => {
                  setLine(i, { description: e.target.value });
                }}
              />
              <FormField
                label="Qty"
                inputMode="decimal"
                value={l.quantity}
                error={errors[`lines.${String(i)}.quantity`]}
                onChange={(e) => {
                  setLine(i, { quantity: e.target.value });
                }}
              />
              <FormField
                label="Price"
                inputMode="decimal"
                value={l.unitPrice}
                error={errors[`lines.${String(i)}.unitPrice`]}
                onChange={(e) => {
                  setLine(i, { unitPrice: e.target.value });
                }}
              />
              <SelectField
                label="Tax rule"
                value={l.taxProfileId}
                onChange={(e) => {
                  setLine(i, { taxProfileId: e.target.value });
                }}
                options={[
                  { value: '', label: 'None' },
                  ...rules.map((r) => ({ value: r.id, label: r.key })),
                ]}
              />
              <Button
                variant="secondary"
                aria-label={`Remove line ${String(i + 1)}`}
                disabled={form.lines.length === 1}
                onClick={() => {
                  setForm({ ...form, lines: form.lines.filter((_, j) => j !== i) });
                }}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
        <Button
          className="mt-3"
          variant="secondary"
          onClick={() => {
            setForm({ ...form, lines: [...form.lines, emptyLine()] });
          }}
        >
          <Plus aria-hidden="true" />
          Add line
        </Button>
        {errors.lines !== undefined && <p className="mt-2 text-destructive">{errors.lines}</p>}
      </Card>
      <Card>
        <TextareaField
          label="Notes"
          hint="Printed on the quotation."
          value={form.notes}
          maxLength={2000}
          onChange={(e) => {
            setForm({ ...form, notes: e.target.value });
          }}
        />
      </Card>
      <div className="flex flex-wrap justify-end gap-2">
        <Button asChild variant="secondary">
          <Link
            to={props.existing === undefined ? '/quotations' : `/quotations/${props.existing.id}`}
          >
            Cancel
          </Link>
        </Button>
        <Button type="submit" pending={action.pending} disabled={form.client === null}>
          {revising ? 'Save new revision' : 'Save quotation'}
        </Button>
      </div>
    </form>
  );
}

export function NewQuotePage() {
  return (
    <>
      <PageHeader
        title="New quotation"
        meta={<ScreenMeta id="S-06">Prepare a quotation for a client.</ScreenMeta>}
      />
      <QuoteForm />
    </>
  );
}

function useQuote(id: string) {
  const call = useApi();
  return useQuery({
    queryKey: ['quotations', 'detail', id],
    queryFn: async () => (await call(`/quotations/${id}`, { schema: dataEnvelope(Quote) })).data,
  });
}

export function EditQuotePage() {
  const { quoteId = '' } = useParams();
  const quote = useQuote(quoteId);
  return (
    <>
      <PageHeader
        title="Change quotation"
        meta={<ScreenMeta id="S-06">Edit, or revise a shared quotation.</ScreenMeta>}
      />
      {quote.isPending && <Skeleton className="h-64 w-full" />}
      {quote.isError && (
        <InlineAlert tone="error" title="This quotation could not be loaded">
          {describeError(quote.error)}
        </InlineAlert>
      )}
      {quote.isSuccess && <QuoteForm existing={quote.data} />}
    </>
  );
}

export function QuoteDetailPage() {
  const { quoteId = '' } = useParams();
  const call = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { session } = useSession();
  const quote = useQuote(quoteId);
  const action = useAction({ invalidate: [['quotations'], ['invoices']] });
  const [dialog, setDialog] = useState<'accept' | 'decline' | null>(null);
  const [acceptance, setAcceptance] = useState({ acceptedOn: todayInIndia(), reference: '' });
  const header = (
    <PageHeader title="Quotation" meta={<ScreenMeta id="S-06">Quotation</ScreenMeta>} />
  );
  if (quote.isPending)
    return (
      <>
        {header}
        <Skeleton className="h-64 w-full" />
      </>
    );
  if (quote.isError)
    return (
      <>
        {header}
        <InlineAlert tone="error" title="This quotation could not be loaded">
          {describeError(quote.error)}
        </InlineAlert>
      </>
    );
  const q = quote.data;
  const m = (v: string) => formatMoney(v, q.currency);
  const post = async (path: string, body: unknown, key?: string) => {
    const res = await call(`/quotations/${q.id}/${path}`, {
      method: 'POST',
      ...(key === undefined ? {} : { headers: { 'Idempotency-Key': key } }),
      body,
      schema: dataEnvelope(Quote),
    });
    queryClient.setQueryData(['quotations', 'detail', q.id], res.data);
    return res.data;
  };
  const acceptErrors = fieldErrors(action.error);
  return (
    <>
      <PageHeader
        title={q.number ?? 'Draft quotation'}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <ScreenMeta id="S-06">
              {q.client.name} · revision {q.revision} · valid until {formatDate(q.validUntil)}
            </ScreenMeta>
            <StatusChip tone={STATE[q.state].tone}>{STATE[q.state].label}</StatusChip>
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {q.state === 'DRAFT' && (
              <Button
                pending={action.pending}
                onClick={() => {
                  void action.run(async () => {
                    await post('share', { expectedRevision: q.revision });
                    return 'Quotation shared. Send it to the client, then record their answer here.';
                  });
                }}
              >
                Mark as shared
              </Button>
            )}
            {q.state === 'SHARED' && (
              <>
                <Button
                  onClick={() => {
                    action.reset();
                    setDialog('accept');
                  }}
                >
                  Record acceptance
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    action.reset();
                    setDialog('decline');
                  }}
                >
                  Declined
                </Button>
              </>
            )}
            {q.state === 'ACCEPTED' && hasPermission(session, 'invoice.create') && (
              <Button
                pending={action.pending}
                onClick={() => {
                  void action.run(async () => {
                    const r = await post('convert', {}, crypto.randomUUID());
                    if (r.invoiceId !== null) void navigate(`/invoices/${r.invoiceId}/edit`);
                    return 'Draft invoice created from the quotation.';
                  });
                }}
              >
                Convert to invoice
              </Button>
            )}
            {q.state !== 'CONVERTED' && (
              <Button asChild variant="secondary">
                <Link to={`/quotations/${q.id}/edit`}>
                  {q.state === 'DRAFT' ? 'Edit' : 'Revise'}
                </Link>
              </Button>
            )}
            {q.invoiceId !== null && (
              <Button asChild variant="secondary">
                <Link to={`/invoices/${q.invoiceId}`}>Open invoice</Link>
              </Button>
            )}
          </div>
        }
      />
      {dialog === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      {q.state === 'EXPIRED' && (
        <InlineAlert tone="warning" title="This quotation has expired" className="mb-4">
          It can no longer be accepted or converted. Revise it with a new validity date.
        </InlineAlert>
      )}
      {q.acceptance !== null && (
        <InlineAlert
          tone="success"
          title={`Revision ${String(q.acceptance.revision)} accepted on ${formatDate(q.acceptance.acceptedOn)}`}
          className="mb-4"
        >
          Evidence: {q.acceptance.reference} (recorded by {q.acceptance.recordedBy}).
        </InlineAlert>
      )}
      {q.declinedReason !== null && (
        <InlineAlert tone="info" title="Declined by the client" className="mb-4">
          {q.declinedReason}
        </InlineAlert>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card>
          <CardTitle>Lines</CardTitle>
          <section aria-label="Quotation lines" className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[28rem] text-left">
              <thead className="text-label text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Description</th>
                  <th className="py-2 pr-3 text-right font-medium">Qty</th>
                  <th className="py-2 text-right font-medium">Price</th>
                </tr>
              </thead>
              <tbody>
                {q.lines.map((l) => (
                  <tr key={l.position} className="border-t border-border">
                    <td className="py-2 pr-3 break-words">{l.description ?? 'Line'}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{l.quantity}</td>
                    <td className="py-2 text-right tabular-nums">{m(l.unitPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {q.notes !== null && <p className="mt-3 text-muted-foreground">{q.notes}</p>}
        </Card>
        <Card>
          <CardTitle>Estimated totals</CardTitle>
          {q.totals === null ? (
            <p className="mt-2 text-muted-foreground">
              Not available until every line is complete.
            </p>
          ) : (
            <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
              <dt>Taxable</dt>
              <dd className="text-right">{m(q.totals.taxable)}</dd>
              {q.totals.taxBreakdown.map((t) => (
                <div key={`${t.code}-${t.rate}`} className="contents">
                  <dt>
                    {t.code} {t.rate}%
                  </dt>
                  <dd className="text-right">{m(t.amount)}</dd>
                </div>
              ))}
              <dt className="font-semibold">Total</dt>
              <dd className="text-right font-semibold">{m(q.totals.total)}</dd>
            </dl>
          )}
          {q.versions.length > 1 && (
            <details className="mt-4">
              <summary className="cursor-pointer">Revisions ({q.versions.length})</summary>
              <ol className="mt-2 grid gap-1 text-caption">
                {q.versions.map((v) => (
                  <li key={v.revision}>
                    Revision {v.revision} · {formatDate(v.quoteDate)}
                    {v.total === null ? '' : ` · ${m(v.total)}`}
                    {v.sharedAt === null ? ' · not shared' : ''}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </Card>
      </div>
      <Dialog
        open={dialog === 'accept'}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        title={`Record acceptance of revision ${String(q.revision)}`}
        description="Record how the client accepted this exact revision. If they accepted an older one, revise and share again."
      >
        <form
          className="grid gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void action
              .run(async () => {
                await post('accept', { revision: q.revision, ...acceptance });
                return 'Acceptance recorded.';
              })
              .then((ok) => {
                if (ok) setDialog(null);
              });
          }}
        >
          <NoticeBanner notice={action.errorNotice()} />
          <FormField
            label="Accepted on"
            type="date"
            value={acceptance.acceptedOn}
            error={acceptErrors.acceptedOn}
            onChange={(e) => {
              setAcceptance({ ...acceptance, acceptedOn: e.target.value });
            }}
          />
          <FormField
            label="Evidence"
            hint="Purchase order number, email subject and date, or similar."
            value={acceptance.reference}
            error={acceptErrors.reference}
            onChange={(e) => {
              setAcceptance({ ...acceptance, reference: e.target.value });
            }}
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setDialog(null);
              }}
            >
              Not yet
            </Button>
            <Button type="submit" pending={action.pending}>
              Record acceptance
            </Button>
          </div>
        </form>
      </Dialog>
      <ReasonDialog
        open={dialog === 'decline'}
        title="Client declined?"
        description="The quotation is closed as declined. You can still revise it later."
        button="Mark declined"
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setDialog(null);
        }}
        onSubmit={(reason) => {
          void action
            .run(async () => {
              await post('decline', { expectedRevision: q.revision, reason });
              return 'Marked as declined.';
            })
            .then((ok) => {
              if (ok) setDialog(null);
            });
        }}
      />
    </>
  );
}
