import { InvoiceDraft, InvoiceOptions, dataEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import { Card, CardTitle } from '../../components/ui/card.js';
import { StatusChip, type StatusTone } from '../../components/ui/status-chip.js';
import { formatDate, formatMoney } from '../../lib/format.js';
import { formatDateTime, useApi } from '../../lib/use-api.js';

export type Invoice = z.infer<typeof InvoiceDraft>;
export type Options = z.infer<typeof InvoiceOptions>;
type State = Invoice['state'];

export const STATE_LABELS: Record<State, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  PENDING_APPROVAL: { label: 'Awaiting approval', tone: 'attention' },
  APPROVED: { label: 'Approved', tone: 'info' },
  STATUTORY_PENDING: { label: 'Registering with IRP', tone: 'attention' },
  ISSUED: { label: 'Issued', tone: 'success' },
  CANCELLED: { label: 'Cancelled', tone: 'error' },
  DISCARDED: { label: 'Discarded', tone: 'neutral' },
};
const PDF_LABELS: Record<string, { label: string; tone: StatusTone }> = {
  NOT_REQUESTED: { label: 'PDF not requested', tone: 'neutral' },
  QUEUED: { label: 'PDF queued', tone: 'info' },
  PROCESSING: { label: 'PDF generating', tone: 'info' },
  READY: { label: 'PDF ready', tone: 'success' },
  FAILED: { label: 'PDF failed', tone: 'error' },
};
const IRP_LABELS: Record<string, { label: string; tone: StatusTone }> = {
  PENDING: { label: 'IRP pending', tone: 'attention' },
  SUBMITTED: { label: 'IRP submitted', tone: 'info' },
  REGISTERED: { label: 'IRP registered', tone: 'success' },
  REJECTED: { label: 'IRP rejected', tone: 'error' },
  UNKNOWN: { label: 'IRP result unknown', tone: 'attention' },
  CANCELLED: { label: 'IRP cancelled', tone: 'neutral' },
};

export function useInvoice(id: string) {
  const call = useApi();
  return useQuery({
    queryKey: ['invoices', 'detail', id],
    queryFn: async () =>
      (await call(`/invoices/${id}`, { schema: dataEnvelope(InvoiceDraft) })).data,
  });
}

export function useInvoiceOptions(enabled = true) {
  const call = useApi();
  return useQuery({
    queryKey: ['invoices', 'options'],
    enabled,
    queryFn: async () =>
      (await call('/invoices/options', { schema: dataEnvelope(InvoiceOptions) })).data,
    staleTime: 60_000,
  });
}

/** Lifecycle, PDF and IRP are separate dimensions (SR-07): one chip each. */
export function StatusChips(props: { invoice: Invoice }) {
  const s = STATE_LABELS[props.invoice.state];
  const pdf = props.invoice.pdf;
  const reg = props.invoice.registration;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <StatusChip tone={s.tone}>{s.label}</StatusChip>
      {reg !== null && (
        <StatusChip tone={IRP_LABELS[reg.status]?.tone ?? 'neutral'}>
          {IRP_LABELS[reg.status]?.label ?? reg.status}
        </StatusChip>
      )}
      {pdf !== null && (
        <StatusChip tone={PDF_LABELS[pdf.status]?.tone ?? 'neutral'}>
          {PDF_LABELS[pdf.status]?.label ?? pdf.status}
        </StatusChip>
      )}
    </span>
  );
}

const money = (amount: string | null | undefined, currency: string | null) =>
  amount === null || amount === undefined || currency === null
    ? '—'
    : formatMoney(amount, currency);

/** Read-only invoice: parties, lines, totals and history (S-09/S-10). */
export function InvoiceView(props: { invoice: Invoice }) {
  const inv = props.invoice;
  const cur = inv.currency;
  return (
    <div className="grid gap-6">
      <Card>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-4">
          <div>
            <dt className="text-caption text-muted-foreground">Client</dt>
            <dd className="font-medium break-words">{inv.client?.name ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">Invoice date</dt>
            <dd>{formatDate(inv.issueDate)}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">Due date</dt>
            <dd>{formatDate(inv.dueDate)}</dd>
          </div>
          <div>
            <dt className="text-caption text-muted-foreground">Currency · place of supply</dt>
            <dd>
              {cur ?? '—'} ·{' '}
              {inv.placeOfSupply === 'OUTSIDE_INDIA' ? 'Outside India' : (inv.placeOfSupply ?? '—')}
            </dd>
          </div>
        </dl>
        {inv.registration?.irn !== undefined && inv.registration.irn !== null && (
          <p className="mt-3 text-caption break-all text-muted-foreground">
            IRN {inv.registration.irn} · Ack. {inv.registration.acknowledgementNo}
          </p>
        )}
      </Card>

      <Card>
        <CardTitle>Lines ({inv.lines.length})</CardTitle>
        <div
          role="region"
          aria-label="Invoice lines"
          tabIndex={0}
          className="relative mt-3 overflow-x-auto"
        >
          <table className="w-full min-w-[560px] text-left">
            <thead className="text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">
                  #
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  Description
                </th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">
                  Qty × price
                </th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">
                  Tax
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l) => (
                <tr key={l.id} className="border-t border-border align-top">
                  <td className="py-2 pr-3">{l.position}</td>
                  <td className="py-2 pr-3 break-words">{l.description ?? '—'}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {l.quantity ?? '—'} × {l.unitPrice ?? '—'}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{money(l.taxTotal, cur)}</td>
                  <td className="py-2 text-right tabular-nums">{money(l.lineTotal, cur)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Totals invoice={inv} />
      </Card>

      <Card>
        <CardTitle>History</CardTitle>
        {inv.history.length === 0 ? (
          <p className="mt-2 text-muted-foreground">No changes of state yet.</p>
        ) : (
          <ol className="mt-3 grid gap-2">
            {inv.history.map((h, i) => (
              <li key={`${h.at}-${String(i)}`} className="text-body">
                <span className="text-caption text-muted-foreground">{formatDateTime(h.at)}</span>{' '}
                <strong>{STATE_LABELS[h.toState].label}</strong>
                {h.actor === null ? ' (system)' : ` by ${h.actor}`}
                {h.reason !== null && (
                  <span className="block text-muted-foreground">Reason: {h.reason}</span>
                )}
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

export function Totals(props: { invoice: Pick<Invoice, 'totals' | 'currency'> }) {
  const t = props.invoice.totals;
  const cur = props.invoice.currency;
  if (t === null)
    return (
      <p className="mt-3 text-muted-foreground">
        Totals appear when every line has a quantity and price.
      </p>
    );
  return (
    <dl className="mt-4 ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
      <dt>Subtotal</dt>
      <dd className="text-right">{money(t.gross, cur)}</dd>
      {!/^0(\.0+)?$/.test(t.lineDiscount) && (
        <>
          <dt>Line discounts</dt>
          <dd className="text-right">−{money(t.lineDiscount, cur)}</dd>
        </>
      )}
      {!/^0(\.0+)?$/.test(t.documentDiscount) && (
        <>
          <dt>Invoice discount</dt>
          <dd className="text-right">−{money(t.documentDiscount, cur)}</dd>
        </>
      )}
      <dt>Taxable value</dt>
      <dd className="text-right">{money(t.taxable, cur)}</dd>
      {t.taxBreakdown.map((b) => (
        <div key={`${b.code}-${b.rate}`} className="contents">
          <dt className="text-muted-foreground">
            {b.code} @ {b.rate}%
          </dt>
          <dd className="text-right text-muted-foreground">{money(b.amount, cur)}</dd>
        </div>
      ))}
      <dt className="border-t border-border pt-1 font-semibold">Total</dt>
      <dd className="border-t border-border pt-1 text-right font-semibold">
        {money(t.total, cur)}
      </dd>
    </dl>
  );
}
