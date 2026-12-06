import {
  InvoiceSummary,
  PAYMENT_METHODS,
  Payment,
  PaymentSummary,
  dataEnvelope,
  listEnvelope,
} from '@billing/validation';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { RELEASE_SCOPE } from '../../app/release.js';
import { useSession } from '../../app/session.js';
import { ClientPicker } from '../../components/pickers/record-pickers.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { StatusChip } from '../../components/ui/status-chip.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { formatDate, formatMoney, todayInIndia } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { useCurrencies } from '../clients/client-form.js';
import { ReasonDialog } from '../invoices/invoice-detail-page.js';
import { ReconciliationPanel } from './reconciliation-panel.js';

type PaymentDto = z.infer<typeof Payment>;
const METHOD_LABELS: Record<(typeof PAYMENT_METHODS)[number], string> = {
  BANK: 'Bank transfer (NEFT/RTGS/IMPS)',
  UPI: 'UPI',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
  CARD: 'Card',
  WIRE: 'International wire',
  OTHER: 'Other',
};

/** S-11 Payments (IMP-22; SR-08): recorded payments, newest first. */
export function PaymentsPage() {
  const call = useApi();
  const { session } = useSession();
  const canRecord = hasPermission(session, 'payment.record');
  const list = useInfiniteQuery({
    queryKey: ['payments', 'list'],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '25' });
      if (pageParam !== null) q.set('cursor', pageParam);
      return call(`/payments?${q.toString()}`, { schema: listEnvelope(PaymentSummary) });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <>
      <PageHeader
        title="Payments"
        meta={
          <ScreenMeta id="S-11">
            Money received, how it was applied to invoices, and reversals. Entries are never edited.
          </ScreenMeta>
        }
        action={
          canRecord && (
            <Button asChild>
              <Link to="/payments/new">
                <Plus aria-hidden="true" />
                Record payment
              </Link>
            </Button>
          )
        }
      />
      {list.isPending && <Skeleton className="h-40 w-full" />}
      {list.isError && (
        <InlineAlert tone="error" title="Payments could not be loaded">
          {describeError(list.error)}
        </InlineAlert>
      )}
      {list.isSuccess && rows.length === 0 && <EmptyState title="No payments yet" />}
      {rows.length > 0 && (
        <Card>
          <div
            role="region"
            aria-label="Payments table"
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[600px] text-left">
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Date
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Client
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Method
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Amount
                  </th>
                  <th scope="col" className="py-2 pr-3 text-right font-medium">
                    Unapplied
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Status
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className="border-t border-border align-top">
                    <td className="py-3 pr-3">
                      <Link
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        to={`/payments/${p.id}`}
                      >
                        {formatDate(p.paymentDate)}
                      </Link>
                    </td>
                    <td className="py-3 pr-3 break-words">{p.clientName}</td>
                    <td className="py-3 pr-3">
                      {METHOD_LABELS[p.method]}
                      {p.reference !== null && (
                        <span className="block text-caption text-muted-foreground break-all">
                          {p.reference}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-right tabular-nums">
                      {formatMoney(p.amount, p.currency)}
                    </td>
                    <td className="py-3 pr-3 text-right tabular-nums">
                      {formatMoney(p.available, p.currency)}
                    </td>
                    <td className="py-3">
                      <StatusChip tone={p.reversed ? 'error' : 'success'}>
                        {p.reversed ? 'Reversed' : 'Posted'}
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

/** Issued invoices of a client that still have something due. */
function useOpenInvoices(clientId: string | null) {
  const call = useApi();
  return useQuery({
    queryKey: ['invoices', 'open', clientId],
    enabled: clientId !== null,
    queryFn: async () => {
      const q = new URLSearchParams({ state: 'ISSUED', clientId: clientId ?? '', limit: '100' });
      const res = await call(`/invoices?${q.toString()}`, { schema: listEnvelope(InvoiceSummary) });
      return res.data.filter((i) => i.balance !== null && !/^0(\.0+)?$/.test(i.balance));
    },
  });
}

/** S-11 Record payment: amount, method, reference, then apply to open invoices. */
export function RecordPaymentPage() {
  const call = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currencies = useCurrencies();
  const [client, setClient] = useState<{ id: string; name: string; currency: string } | null>(null);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [date, setDate] = useState(todayInIndia());
  const [method, setMethod] = useState<(typeof PAYMENT_METHODS)[number]>('BANK');
  const [reference, setReference] = useState('');
  const [detail, setDetail] = useState('');
  const [apply, setApply] = useState<Record<string, string>>({});
  const [key] = useState(() => crypto.randomUUID());
  const action = useAction({ invalidate: [['payments'], ['invoices']] });
  const open = useOpenInvoices(client?.id ?? null);
  const invoices = (open.data ?? []).filter((i) => i.currency === currency);
  const errors = fieldErrors(action.error);

  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const allocations = Object.entries(apply)
        .filter(([, v]) => v.trim() !== '' && !/^0(\.0+)?$/.test(v.trim()))
        .map(([invoiceId, v]) => ({ invoiceId, amount: v.trim() }));
      const res = await call('/payments', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: {
          clientId: client?.id,
          amount: amount.trim(),
          currency,
          paymentDate: date,
          method,
          ...(reference.trim() === '' ? {} : { reference: reference.trim() }),
          ...(detail.trim() === '' ? {} : { methodDetail: detail.trim() }),
          allocations,
        },
        schema: dataEnvelope(Payment),
      });
      await queryClient.invalidateQueries({ queryKey: ['invoices'] });
      void navigate(`/payments/${res.data.id}`);
      return 'Payment recorded.';
    });
  };

  return (
    <>
      <PageHeader
        title="Record payment"
        meta={
          <ScreenMeta id="S-11">
            Recorded payments can't be edited; a mistake is corrected by reversing it.
          </ScreenMeta>
        }
      />
      <NoticeBanner notice={action.errorNotice()} />
      <form className="grid gap-6 lg:grid-cols-2" noValidate onSubmit={submit}>
        <Card className="min-w-0">
          <CardTitle>Payment</CardTitle>
          <div className="mt-3 grid gap-4">
            {client === null ? (
              <ClientPicker
                selected={null}
                onSelect={(c) => {
                  if (c === null) return;
                  setClient({ id: c.id, name: c.name, currency: c.defaultCurrency });
                  setCurrency(c.defaultCurrency);
                  setApply({});
                }}
              />
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-input-border p-3">
                <span className="font-medium">{client.name}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setClient(null);
                    setApply({});
                  }}
                >
                  Change client
                </Button>
              </div>
            )}
            {errors.clientId !== undefined && (
              <p className="text-caption text-destructive">{errors.clientId}</p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                label="Amount received"
                inputMode="decimal"
                required
                value={amount}
                error={errors.amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                }}
              />
              <SelectField
                label="Currency"
                value={currency}
                options={(currencies.data ?? []).map((c) => ({ value: c.code, label: c.code }))}
                onChange={(e) => {
                  setCurrency(e.target.value);
                  setApply({});
                }}
              />
              <FormField
                label="Payment date"
                type="date"
                required
                value={date}
                error={errors.paymentDate}
                onChange={(e) => {
                  setDate(e.target.value);
                }}
              />
              <SelectField
                label="Method"
                value={method}
                options={PAYMENT_METHODS.map((m) => ({ value: m, label: METHOD_LABELS[m] }))}
                onChange={(e) => {
                  setMethod(e.target.value as (typeof PAYMENT_METHODS)[number]);
                }}
              />
              {method !== 'CASH' && method !== 'OTHER' && (
                <FormField
                  label="Reference (UTR, transaction or cheque no.)"
                  required
                  value={reference}
                  error={errors.reference}
                  onChange={(e) => {
                    setReference(e.target.value);
                  }}
                />
              )}
              {method === 'OTHER' && (
                <FormField
                  label="How was it paid?"
                  required
                  value={detail}
                  error={errors.methodDetail}
                  onChange={(e) => {
                    setDetail(e.target.value);
                  }}
                />
              )}
            </div>
          </div>
        </Card>
        <Card className="min-w-0">
          <CardTitle>Apply to invoices</CardTitle>
          <p className="mt-1 text-caption text-muted-foreground">
            Anything not applied stays as the client's unapplied credit.
          </p>
          {client === null && (
            <p className="mt-3 text-muted-foreground">Choose the client first.</p>
          )}
          {open.isPending && client !== null && <Skeleton className="mt-3 h-24 w-full" />}
          {client !== null && open.isSuccess && invoices.length === 0 && (
            <p className="mt-3 text-muted-foreground">
              No unpaid {currency} invoices for this client.
            </p>
          )}
          {errors.allocations !== undefined && (
            <p className="mt-2 text-caption text-destructive">{errors.allocations}</p>
          )}
          <ul className="mt-3 grid gap-3">
            {invoices.map((inv, i) => (
              <li
                key={inv.id}
                className="flex flex-wrap items-end justify-between gap-3 rounded-[var(--radius-panel)] border border-border p-3"
              >
                <span className="min-w-0">
                  <span className="block font-medium">{inv.number}</span>
                  <span className="block text-caption text-muted-foreground">
                    Due {formatDate(inv.dueDate)} ·{' '}
                    {formatMoney(inv.balance ?? '0', inv.currency ?? currency)} to pay
                    {inv.overdue && ' · overdue'}
                  </span>
                </span>
                <span className="flex items-end gap-2">
                  <FormField
                    className="w-32"
                    label={`Apply to ${inv.number ?? 'invoice'}`}
                    inputMode="decimal"
                    value={apply[inv.id] ?? ''}
                    error={errors[`allocations.${String(i)}.amount`]}
                    onChange={(e) => {
                      setApply((a) => ({ ...a, [inv.id]: e.target.value }));
                    }}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setApply((a) => ({ ...a, [inv.id]: inv.balance ?? '' }));
                    }}
                  >
                    Full
                  </Button>
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-4">
            <Button
              type="submit"
              pending={action.pending}
              disabled={client === null || amount.trim() === ''}
            >
              Record payment
            </Button>
          </div>
        </Card>
      </form>
    </>
  );
}

/** S-11 payment detail: allocations, unapplied amount, reversal. */
export function PaymentDetailPage() {
  const { paymentId = '' } = useParams();
  const call = useApi();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const [reversing, setReversing] = useState(false);
  const action = useAction({ invalidate: [['payments'], ['invoices']] });
  const payment = useQuery({
    queryKey: ['payments', 'detail', paymentId],
    queryFn: async () =>
      (await call(`/payments/${paymentId}`, { schema: dataEnvelope(Payment) })).data,
  });
  const header = (
    <PageHeader
      title="Payment"
      meta={<ScreenMeta id="S-11">A recorded payment and where it was applied.</ScreenMeta>}
    />
  );
  if (payment.isPending)
    return (
      <>
        {header}
        <Skeleton className="h-64 w-full" />
      </>
    );
  if (payment.isError)
    return (
      <>
        {header}
        <InlineAlert tone="error" title="This payment could not be loaded">
          {describeError(payment.error)}
        </InlineAlert>
      </>
    );
  const p: PaymentDto = payment.data;
  const m = (v: string) => formatMoney(v, p.currency);
  return (
    <>
      <PageHeader
        title={`${m(p.amount)} from ${p.client.name}`}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <ScreenMeta id="S-11">
              {formatDate(p.paymentDate)} · {METHOD_LABELS[p.method]}
              {p.reference === null ? '' : ` · ${p.reference}`}
            </ScreenMeta>
            <StatusChip tone={p.reversed ? 'error' : 'success'}>
              {p.reversed ? 'Reversed' : 'Posted'}
            </StatusChip>
          </span>
        }
        action={
          !p.reversed &&
          hasPermission(session, 'payment.reverse') && (
            <Button
              variant="secondary"
              onClick={() => {
                action.reset();
                setReversing(true);
              }}
            >
              Reverse payment
            </Button>
          )
        }
      />
      {!reversing && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      {p.possibleDuplicates.length > 0 && (
        <InlineAlert tone="warning" title="This may be a duplicate" className="mb-4">
          Another payment from this client has the same method, reference and amount within a week.{' '}
          {p.possibleDuplicates.map((d) => (
            <Link key={d.id} className="underline" to={`/payments/${d.id}`}>
              {formatDate(d.paymentDate)}
            </Link>
          ))}
        </InlineAlert>
      )}
      {p.reversal !== null && (
        <InlineAlert
          tone="info"
          title={`Reversed on ${formatDate(p.reversal.effectiveDate)} by ${p.reversal.actor}`}
          className="mb-4"
        >
          Reason: {p.reversal.reason}. Its allocations were undone and the invoices are due again.
        </InlineAlert>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardTitle>Summary</CardTitle>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
            <dt>Received</dt>
            <dd className="text-right">{m(p.amount)}</dd>
            <dt>Applied to invoices</dt>
            <dd className="text-right">{m(p.allocated)}</dd>
            <dt className="font-semibold">Unapplied</dt>
            <dd className="text-right font-semibold">{m(p.available)}</dd>
          </dl>
          <p className="mt-3 text-caption text-muted-foreground">Recorded by {p.recordedBy}.</p>
        </Card>
        <Card>
          <CardTitle>Allocations</CardTitle>
          {p.allocations.length === 0 ? (
            <p className="mt-2 text-muted-foreground">Not applied to any invoice.</p>
          ) : (
            <ul className="mt-3 grid gap-2">
              {p.allocations.map((a) => (
                <li key={a.id} className="flex justify-between gap-3">
                  <span>
                    <Link
                      className="text-primary underline underline-offset-2"
                      to={`/invoices/${a.invoiceId}`}
                    >
                      {a.invoiceNumber ?? 'Invoice'}
                    </Link>{' '}
                    <span className="text-caption text-muted-foreground">
                      {a.kind === 'APPLY' ? 'applied' : 'undone'} {formatDate(a.effectiveDate)}
                    </span>
                  </span>
                  <span className="tabular-nums">
                    {a.kind === 'APPLY' ? '' : '−'}
                    {m(a.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {RELEASE_SCOPE === 'v1' && (
        <ReconciliationPanel
          paymentId={p.id}
          currency={p.currency}
          amount={p.amount}
          reversed={p.reversed}
        />
      )}
      <ReasonDialog
        open={reversing}
        title="Reverse this payment?"
        description="Use this when the money did not arrive or was returned (e.g. a bounced cheque). Every allocation is undone and the invoices become due again. It can't be undone; record a new payment if needed."
        button="Reverse payment"
        destructive
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setReversing(false);
        }}
        onSubmit={(reason) => {
          void action
            .run(async () => {
              const res = await call(`/payments/${p.id}/reverse`, {
                method: 'POST',
                headers: { 'Idempotency-Key': crypto.randomUUID() },
                body: { reason },
                schema: dataEnvelope(Payment),
              });
              queryClient.setQueryData(['payments', 'detail', p.id], res.data);
              return 'Payment reversed.';
            })
            .then((ok) => {
              if (ok) setReversing(false);
            });
        }}
      />
    </>
  );
}
