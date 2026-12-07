import {
  CreditNote,
  CreditNoteSummary,
  Creditable,
  dataEnvelope,
  listEnvelope,
} from '@billing/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type SubmitEvent, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import type { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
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
import { formatDate, formatMoney } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';

/**
 * S-12 credit notes (IMP-27; SR-12; WF-14): credit lines of one issued invoice by
 * quantity or value, within what remains; maker-checker approval; issue applies the
 * credit to the invoice and keeps any excess as unapplied client credit.
 */
type CreditDto = z.output<typeof CreditNote>;
type State = CreditDto['state'];

const STATE: Record<State, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  APPROVED: { label: 'Approved', tone: 'info' },
  STATUTORY_PENDING: { label: 'Awaiting IRP', tone: 'attention' },
  ISSUED: { label: 'Issued', tone: 'success' },
  CANCELLED: { label: 'Cancelled', tone: 'error' },
};

export function CreditNotesPage() {
  const call = useApi();
  const list = useQuery({
    queryKey: ['credit-notes', 'list'],
    queryFn: async () =>
      (await call('/credit-notes', { schema: listEnvelope(CreditNoteSummary) })).data,
  });
  return (
    <>
      <PageHeader
        title="Credit notes"
        meta={
          <ScreenMeta id="S-12">
            Corrections to issued invoices. Start one from the invoice you are crediting.
          </ScreenMeta>
        }
      />
      {list.isPending && <Skeleton className="h-40 w-full" />}
      {list.isError && (
        <InlineAlert tone="error" title="Credit notes could not be loaded">
          {describeError(list.error)}
        </InlineAlert>
      )}
      {list.isSuccess && list.data.length === 0 && (
        <EmptyState title="No credit notes yet">
          Open an issued invoice and choose <strong>Create credit note</strong>.
        </EmptyState>
      )}
      {list.isSuccess && list.data.length > 0 && (
        <section aria-label="Credit notes table" className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left">
            <thead className="text-label text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">Credit note</th>
                <th className="py-2 pr-3 font-medium">Invoice</th>
                <th className="py-2 pr-3 font-medium">Client</th>
                <th className="py-2 pr-3 text-right font-medium">Total</th>
                <th className="py-2 pr-3 text-right font-medium">Unapplied</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((c) => (
                <tr key={c.id} className="border-t border-border">
                  <td className="py-2 pr-3">
                    <Link
                      className="text-primary underline underline-offset-2"
                      to={`/credit-notes/${c.id}`}
                    >
                      {c.number ?? 'Draft'}
                    </Link>
                  </td>
                  <td className="py-2 pr-3">{c.invoiceNumber ?? '—'}</td>
                  <td className="py-2 pr-3">{c.clientName}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {formatMoney(c.total, c.currency)}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {formatMoney(c.unapplied, c.currency)}
                  </td>
                  <td className="py-2">
                    <StatusChip tone={STATE[c.state].tone}>{STATE[c.state].label}</StatusChip>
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

/** New credit note for `?invoiceId=`: one row per original line, with what remains. */
export function NewCreditNotePage() {
  const [params] = useSearchParams();
  const invoiceId = params.get('invoiceId') ?? '';
  const call = useApi();
  const navigate = useNavigate();
  const action = useAction({ invalidate: [['credit-notes'], ['invoices']] });
  const [reason, setReason] = useState('');
  const [rows, setRows] = useState<Record<string, { mode: 'quantity' | 'taxable'; value: string }>>(
    {},
  );
  const creditable = useQuery({
    queryKey: ['invoices', 'creditable', invoiceId],
    enabled: invoiceId !== '',
    queryFn: async () =>
      (await call(`/invoices/${invoiceId}/creditable`, { schema: dataEnvelope(Creditable) })).data,
  });
  const header = (
    <PageHeader
      title="New credit note"
      meta={<ScreenMeta id="S-12">Credit part or all of an issued invoice.</ScreenMeta>}
    />
  );
  if (invoiceId === '')
    return (
      <>
        {header}
        <InlineAlert tone="info" title="Start from an invoice">
          Open the issued invoice you want to credit and choose <strong>Create credit note</strong>.
        </InlineAlert>
      </>
    );
  if (creditable.isPending)
    return (
      <>
        {header}
        <Skeleton className="h-64 w-full" />
      </>
    );
  if (creditable.isError)
    return (
      <>
        {header}
        <InlineAlert tone="error" title="This invoice could not be loaded">
          {describeError(creditable.error)}
        </InlineAlert>
      </>
    );
  const data = creditable.data;
  const errors = fieldErrors(action.error);
  const chosen = data.lines
    .map((l, i) => ({ l, i, r: rows[l.invoiceItemId] }))
    .filter((x) => x.r !== undefined && x.r.value.trim() !== '');
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void action.run(async () => {
      const res = await call('/credit-notes', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: {
          invoiceId,
          reason,
          lines: chosen.map(({ l, r }) => ({
            invoiceItemId: l.invoiceItemId,
            [r?.mode ?? 'taxable']: r?.value.trim(),
          })),
        },
        schema: dataEnvelope(CreditNote),
      });
      void navigate(`/credit-notes/${res.data.id}`);
      return 'Credit note saved as a draft.';
    });
  };
  return (
    <>
      {header}
      <NoticeBanner notice={action.errorNotice()} />
      <form onSubmit={submit} className="grid gap-6" noValidate>
        <Card>
          <CardTitle>Lines to credit</CardTitle>
          <p className="mt-1 text-caption text-muted-foreground">
            Credit a quantity, or a taxable value for price corrections. Tax is credited in
            proportion, at the original rates. Leave a line empty to keep it.
          </p>
          <ul className="mt-4 grid gap-4">
            {data.lines.map((l, i) => {
              const r = rows[l.invoiceItemId] ?? {
                mode: l.quantity === null ? ('taxable' as const) : ('quantity' as const),
                value: '',
              };
              const set = (next: Partial<typeof r>) => {
                setRows((prev) => ({ ...prev, [l.invoiceItemId]: { ...r, ...next } }));
              };
              const index = chosen.findIndex((c) => c.i === i);
              const err =
                index < 0
                  ? undefined
                  : (errors[`lines.${String(index)}.${r.mode}`] ??
                    errors[`lines.${String(index)}.invoiceItemId`]);
              const nothingLeft = l.remainingTaxable === '0.00' || Number(l.remainingTaxable) === 0;
              return (
                <li
                  key={l.invoiceItemId}
                  className="grid gap-2 rounded-[var(--radius-control)] border border-border p-3 md:grid-cols-[1fr_12rem_12rem] md:items-end"
                >
                  <div className="min-w-0">
                    <p className="font-medium break-words">
                      {l.position}. {l.description ?? 'Line'}
                    </p>
                    <p className="text-caption text-muted-foreground">
                      {nothingLeft
                        ? 'Already fully credited.'
                        : `Can still credit ${l.remainingQuantity === null ? '' : `${l.remainingQuantity} of ${l.quantity ?? ''} · `}${formatMoney(l.remainingTaxable, data.currency)} taxable`}
                    </p>
                  </div>
                  <SelectField
                    label="Credit by"
                    value={r.mode}
                    disabled={nothingLeft}
                    onChange={(e) => {
                      set({ mode: e.target.value === 'quantity' ? 'quantity' : 'taxable' });
                    }}
                    options={[
                      ...(l.quantity === null ? [] : [{ value: 'quantity', label: 'Quantity' }]),
                      { value: 'taxable', label: 'Taxable value' },
                    ]}
                  />
                  <FormField
                    label={r.mode === 'quantity' ? 'Quantity to credit' : 'Value to credit'}
                    inputMode="decimal"
                    value={r.value}
                    disabled={nothingLeft}
                    error={err}
                    onChange={(e) => {
                      set({ value: e.target.value });
                    }}
                  />
                </li>
              );
            })}
          </ul>
          {errors.lines !== undefined && <p className="mt-2 text-destructive">{errors.lines}</p>}
        </Card>
        <Card>
          <TextareaField
            label="Reason"
            hint="Printed on the credit note and kept in the history."
            required
            value={reason}
            maxLength={500}
            error={errors.reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </Card>
        <div className="flex flex-wrap justify-end gap-2">
          <Button asChild variant="secondary">
            <Link to={`/invoices/${invoiceId}`}>Back to invoice</Link>
          </Button>
          <Button type="submit" pending={action.pending} disabled={chosen.length === 0}>
            Save draft
          </Button>
        </div>
      </form>
    </>
  );
}

export function CreditNoteDetailPage() {
  const { creditNoteId = '' } = useParams();
  const call = useApi();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const can = (p: string) => hasPermission(session, p);
  const action = useAction({ invalidate: [['credit-notes'], ['invoices']] });
  const [confirm, setConfirm] = useState(false);
  const [issueKey, setIssueKey] = useState('');
  const credit = useQuery({
    queryKey: ['credit-notes', 'detail', creditNoteId],
    queryFn: async () =>
      (await call(`/credit-notes/${creditNoteId}`, { schema: dataEnvelope(CreditNote) })).data,
  });
  const header = (
    <PageHeader title="Credit note" meta={<ScreenMeta id="S-12">Credit note</ScreenMeta>} />
  );
  if (credit.isPending)
    return (
      <>
        {header}
        <Skeleton className="h-64 w-full" />
      </>
    );
  if (credit.isError)
    return (
      <>
        {header}
        <InlineAlert tone="error" title="This credit note could not be loaded">
          {describeError(credit.error)}
        </InlineAlert>
      </>
    );
  const c = credit.data;
  const m = (v: string) => formatMoney(v, c.currency);
  const mine = session?.user.id === c.createdBy.id && !can('document.approveown');
  const command = async (path: string, key?: string) => {
    const res = await call(`/credit-notes/${c.id}/${path}`, {
      method: 'POST',
      ...(key === undefined ? {} : { headers: { 'Idempotency-Key': key } }),
      body: { expectedRevision: c.revision },
      schema: dataEnvelope(CreditNote),
    });
    queryClient.setQueryData(['credit-notes', 'detail', c.id], res.data);
  };
  return (
    <>
      <PageHeader
        title={c.number ?? 'Draft credit note'}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <ScreenMeta id="S-12">
              Credits{' '}
              <Link className="underline" to={`/invoices/${c.invoice.id}`}>
                {c.invoice.number ?? 'invoice'}
              </Link>{' '}
              · {c.client.name}
            </ScreenMeta>
            <StatusChip tone={STATE[c.state].tone}>{STATE[c.state].label}</StatusChip>
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {c.state === 'DRAFT' && can('invoice.approve') && (
              <Button
                disabled={mine}
                title={
                  mine
                    ? 'You prepared this credit note; an administrator must approve it.'
                    : undefined
                }
                pending={action.pending}
                onClick={() => {
                  void action.run(async () => {
                    await command('approve');
                    return 'Credit note approved.';
                  });
                }}
              >
                Approve
              </Button>
            )}
            {c.state === 'APPROVED' && can('invoice.issue') && (
              <Button
                onClick={() => {
                  action.reset();
                  setIssueKey(crypto.randomUUID());
                  setConfirm(true);
                }}
              >
                Issue credit note
              </Button>
            )}
          </div>
        }
      />
      {!confirm && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      {c.state === 'DRAFT' && mine && (
        <InlineAlert tone="info" title="Waiting for approval" className="mb-4">
          You prepared this credit note, so another Finance or Administrator user must approve it.
        </InlineAlert>
      )}
      {c.state === 'ISSUED' && c.unapplied !== '0.00' && Number(c.unapplied) > 0 && (
        <InlineAlert
          tone="warning"
          title={`${m(c.unapplied)} is unapplied client credit`}
          className="mb-4"
        >
          The invoice had less outstanding than the credit. The remainder is kept for the client;
          refunds and use on other invoices await a finance policy.
        </InlineAlert>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card>
          <CardTitle>Lines</CardTitle>
          <section aria-label="Credited lines" className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left">
              <thead className="text-label text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">Line</th>
                  <th className="py-2 pr-3 text-right font-medium">Qty</th>
                  <th className="py-2 pr-3 text-right font-medium">Taxable</th>
                  <th className="py-2 pr-3 text-right font-medium">Tax</th>
                  <th className="py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {c.lines.map((l) => (
                  <tr key={l.id} className="border-t border-border align-top">
                    <td className="py-2 pr-3 break-words">
                      {l.position}. {l.description ?? 'Line'}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{l.quantity ?? 'Value'}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{m(l.taxable)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {l.taxes.map((t) => (
                        <span key={t.code} className="block">
                          {t.code} {t.rate}% {m(t.amount)}
                        </span>
                      ))}
                    </td>
                    <td className="py-2 text-right tabular-nums">{m(l.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <p className="mt-4 text-caption text-muted-foreground">Reason: {c.reason}</p>
        </Card>
        <Card>
          <CardTitle>Totals</CardTitle>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
            <dt>Taxable</dt>
            <dd className="text-right">{m(c.taxable)}</dd>
            <dt>Tax</dt>
            <dd className="text-right">{m(c.taxTotal)}</dd>
            <dt className="font-semibold">Credit total</dt>
            <dd className="text-right font-semibold">{m(c.total)}</dd>
            {c.state === 'ISSUED' && (
              <>
                <dt>Applied to the invoice</dt>
                <dd className="text-right">{m(c.applied)}</dd>
                <dt>Unapplied</dt>
                <dd className="text-right">{m(c.unapplied)}</dd>
              </>
            )}
          </dl>
          <p className="mt-3 text-caption text-muted-foreground">
            Prepared by {c.createdBy.name}
            {c.approvedBy === null ? '' : ` · approved by ${c.approvedBy.name}`}
            {c.issueDate === null ? '' : ` · issued ${formatDate(c.issueDate)}`}
          </p>
        </Card>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={(o) => {
          if (!o) setConfirm(false);
        }}
        title="Issue this credit note?"
        description="It receives the next credit note number, is frozen, and is applied to the original invoice. This can't be undone."
      >
        <NoticeBanner notice={action.errorNotice()} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setConfirm(false);
            }}
          >
            Not yet
          </Button>
          <Button
            pending={action.pending}
            onClick={() => {
              void action
                .run(async () => {
                  await command('issue', issueKey);
                  return 'Credit note issued.';
                })
                .then((ok) => {
                  if (ok) setConfirm(false);
                });
            }}
          >
            Issue credit note
          </Button>
        </div>
      </Dialog>
    </>
  );
}
