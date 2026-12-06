import { InvoiceOptions, Receipt, Settlement, dataEnvelope } from '@billing/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type SubmitEvent, useState } from 'react';
import { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { FormField } from '../../components/ui/form-field.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { SelectField } from '../../components/ui/select-field.js';
import { StatusChip, type StatusTone } from '../../components/ui/status-chip.js';
import { TextareaField } from '../../components/ui/textarea-field.js';
import { ApiRequestError } from '../../lib/api.js';
import { fieldErrors } from '../../lib/errors.js';
import { formatDate, formatMoney, todayInIndia } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';

/**
 * Receipt and bank settlement for one payment (IMP-27; SR-15.1–2; AT-15). The receipt is
 * issued once and kept after a reversal (marked reversed). Settlements are appended
 * versions: gross − fee = net, fees never reduce what the invoices received, and a bank
 * amount that differs from the payment is a discrepancy that needs a reason.
 */
const SETTLEMENT: Record<
  z.output<typeof Settlement>['status'],
  { label: string; tone: StatusTone }
> = {
  UNRECONCILED: { label: 'Not reconciled', tone: 'neutral' },
  RECONCILED: { label: 'Reconciled', tone: 'success' },
  DISCREPANCY: { label: 'Discrepancy', tone: 'attention' },
  INVALIDATED: { label: 'Invalidated', tone: 'error' },
};

export function ReconciliationPanel(props: {
  paymentId: string;
  currency: string;
  amount: string;
  reversed: boolean;
}) {
  const call = useApi();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const canRecord = hasPermission(session, 'payment.record');
  const m = (v: string) => formatMoney(v, props.currency);
  const receipt = useQuery({
    queryKey: ['payments', 'receipt', props.paymentId],
    retry: false,
    queryFn: async () => {
      try {
        return (
          await call(`/payments/${props.paymentId}/receipt`, { schema: dataEnvelope(Receipt) })
        ).data;
      } catch (error) {
        if (error instanceof ApiRequestError && error.code === 'NOT_FOUND') return null;
        throw error;
      }
    },
  });
  const history = useQuery({
    queryKey: ['payments', 'settlements', props.paymentId],
    queryFn: async () =>
      (
        await call(`/payments/${props.paymentId}/settlements`, {
          schema: dataEnvelope(z.array(Settlement)),
        })
      ).data,
  });
  const options = useQuery({
    queryKey: ['invoices', 'options'],
    enabled: canRecord,
    queryFn: async () =>
      (await call('/invoices/options', { schema: dataEnvelope(InvoiceOptions) })).data,
  });
  const receiptAction = useAction({ invalidate: [['payments', 'receipt', props.paymentId]] });
  const settleAction = useAction({ invalidate: [['payments', 'settlements', props.paymentId]] });
  const [registrationId, setRegistrationId] = useState('');
  const [form, setForm] = useState({
    status: 'RECONCILED',
    settlementDate: todayInIndia(),
    gross: props.amount,
    fee: '0',
    reason: '',
  });
  const errors = fieldErrors(settleAction.error);
  const net = (() => {
    const g = Number(form.gross);
    const f = Number(form.fee);
    return Number.isFinite(g) && Number.isFinite(f) && form.gross !== ''
      ? (g - f).toFixed(2)
      : null;
  })();
  const latest = history.data?.[0];
  const registrations = options.data?.registrations ?? [];
  const regValue = registrationId === '' ? (registrations[0]?.id ?? '') : registrationId;

  const settle = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void settleAction.run(async () => {
      const res = await call(`/payments/${props.paymentId}/settlements`, {
        method: 'POST',
        body: {
          expectedVersion: latest?.version ?? 0,
          status: form.status,
          ...(form.settlementDate === '' ? {} : { settlementDate: form.settlementDate }),
          ...(form.gross === '' ? {} : { gross: form.gross }),
          ...(form.fee === '' ? {} : { fee: form.fee }),
          ...(form.reason.trim() === '' ? {} : { reason: form.reason.trim() }),
        },
        schema: dataEnvelope(z.array(Settlement)),
      });
      queryClient.setQueryData(['payments', 'settlements', props.paymentId], res.data);
      return 'Settlement recorded.';
    });
  };

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      <Card>
        <CardTitle>Receipt</CardTitle>
        <NoticeBanner notice={receiptAction.notice ?? receiptAction.errorNotice()} />
        {receipt.data === undefined ? (
          <p className="mt-2 text-muted-foreground">Loading…</p>
        ) : receipt.data === null ? (
          props.reversed || !canRecord ? (
            <p className="mt-2 text-muted-foreground">No receipt was issued.</p>
          ) : (
            <div className="mt-3 grid gap-3">
              <SelectField
                label="Issue under registration"
                value={regValue}
                onChange={(e) => {
                  setRegistrationId(e.target.value);
                }}
                options={registrations.map((r) => ({ value: r.id, label: r.label }))}
              />
              <div>
                <Button
                  pending={receiptAction.pending}
                  disabled={regValue === ''}
                  onClick={() => {
                    void receiptAction.run(async () => {
                      const res = await call(`/payments/${props.paymentId}/receipt`, {
                        method: 'POST',
                        headers: { 'Idempotency-Key': crypto.randomUUID() },
                        body: { registrationId: regValue },
                        schema: dataEnvelope(Receipt),
                      });
                      queryClient.setQueryData(['payments', 'receipt', props.paymentId], res.data);
                      return `Receipt ${res.data.number} issued.`;
                    });
                  }}
                >
                  Issue receipt
                </Button>
              </div>
            </div>
          )
        ) : (
          <div className="mt-3">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{receipt.data.number}</span>
              <StatusChip tone={receipt.data.status === 'VALID' ? 'success' : 'error'}>
                {receipt.data.status === 'VALID' ? 'Valid' : 'Reversed'}
              </StatusChip>
              <span className="text-caption text-muted-foreground">
                {formatDate(receipt.data.issueDate)} · {receipt.data.issuedBy}
              </span>
            </p>
            <dl className="mt-3 grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
              {receipt.data.allocations.map((a, i) => (
                <div key={i} className="contents">
                  <dt>{a.invoiceNumber ?? 'Invoice'}</dt>
                  <dd className="text-right">{m(a.amount)}</dd>
                </div>
              ))}
              <dt>Unapplied</dt>
              <dd className="text-right">{m(receipt.data.unapplied)}</dd>
              <dt className="font-semibold">Received</dt>
              <dd className="text-right font-semibold">{m(receipt.data.amount)}</dd>
            </dl>
            {receipt.data.status === 'REVERSED' && (
              <p className="mt-2 text-caption text-muted-foreground">
                The payment was reversed after this receipt was issued. The original is kept.
              </p>
            )}
          </div>
        )}
      </Card>

      <Card>
        <CardTitle>Bank settlement</CardTitle>
        <NoticeBanner notice={settleAction.notice ?? settleAction.errorNotice()} />
        {latest === undefined ? (
          <p className="mt-2 text-muted-foreground">Not reconciled with the bank yet.</p>
        ) : (
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <StatusChip tone={SETTLEMENT[latest.status].tone}>
              {SETTLEMENT[latest.status].label}
            </StatusChip>
            {latest.net !== null && (
              <span className="tabular-nums">
                {formatMoney(latest.gross ?? '0', latest.currency ?? props.currency)} − fee{' '}
                {formatMoney(latest.fee ?? '0', latest.currency ?? props.currency)} ={' '}
                {formatMoney(latest.net, latest.currency ?? props.currency)}
              </span>
            )}
          </p>
        )}
        {canRecord && !props.reversed && (
          <form onSubmit={settle} className="mt-4 grid gap-3" noValidate>
            <SelectField
              label="Result"
              value={form.status}
              onChange={(e) => {
                setForm({ ...form, status: e.target.value });
              }}
              options={[
                { value: 'RECONCILED', label: 'Matches the bank' },
                { value: 'DISCREPANCY', label: 'Differs from the bank' },
                { value: 'UNRECONCILED', label: 'Not checked yet' },
              ]}
            />
            <div className="grid gap-3 sm:grid-cols-3">
              <FormField
                label="Bank date"
                type="date"
                value={form.settlementDate}
                error={errors.settlementDate}
                onChange={(e) => {
                  setForm({ ...form, settlementDate: e.target.value });
                }}
              />
              <FormField
                label="Amount received"
                inputMode="decimal"
                value={form.gross}
                error={errors.gross}
                onChange={(e) => {
                  setForm({ ...form, gross: e.target.value });
                }}
              />
              <FormField
                label="Bank fee"
                inputMode="decimal"
                value={form.fee}
                error={errors.fee}
                onChange={(e) => {
                  setForm({ ...form, fee: e.target.value });
                }}
              />
            </div>
            <p className="text-caption text-muted-foreground">
              Net {net === null ? '—' : m(net)}. Fees are recorded here only: the invoices keep the
              full {m(props.amount)}.
            </p>
            <TextareaField
              label="Note"
              hint={form.status === 'DISCREPANCY' ? 'Required: what differs and why.' : 'Optional.'}
              value={form.reason}
              maxLength={500}
              error={errors.reason}
              onChange={(e) => {
                setForm({ ...form, reason: e.target.value });
              }}
            />
            <div>
              <Button type="submit" pending={settleAction.pending}>
                Record settlement
              </Button>
            </div>
          </form>
        )}
        {(history.data?.length ?? 0) > 0 && (
          <details className="mt-4">
            <summary className="cursor-pointer">History ({history.data?.length})</summary>
            <ol className="mt-2 grid gap-1 text-caption">
              {history.data?.map((h) => (
                <li key={h.version}>
                  v{h.version} · {SETTLEMENT[h.status].label} · {h.actor}
                  {h.reason === null ? '' : ` · ${h.reason}`}
                </li>
              ))}
            </ol>
          </details>
        )}
      </Card>
    </div>
  );
}
