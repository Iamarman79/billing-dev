import { TaxRule, dataEnvelope, listEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { type SubmitEvent, useState } from 'react';
import type { z } from 'zod';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { FormField } from '../../components/ui/form-field.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { SelectField } from '../../components/ui/select-field.js';
import { StatusChip } from '../../components/ui/status-chip.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';

type Rule = z.output<typeof TaxRule>;
type Kind = 'EXEMPT_NON_GST' | 'EXEMPT_INTERNATIONAL' | 'FOREIGN_VAT';

const KINDS: { value: Kind; label: string; hint: string }[] = [
  {
    value: 'FOREIGN_VAT',
    label: 'Charge VAT / foreign tax (international invoices)',
    hint: "Adds the country's VAT or sales tax at the rate you enter.",
  },
  {
    value: 'EXEMPT_INTERNATIONAL',
    label: 'Exempt (international invoices)',
    hint: 'No tax: outside the scope of Indian GST.',
  },
  {
    value: 'EXEMPT_NON_GST',
    label: 'Exempt (non-GST invoices)',
    hint: 'No tax: for invoices in India without GST.',
  },
];
const KIND_OF: Record<string, string> = {
  NON_GST: 'Non-GST',
  FOREIGN: 'International',
  IN_GST: 'GST',
};
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Settings → Tax rules: administrators add exempt and VAT rules for non-GST and
 * international invoices. They then appear in the invoice editor's "Tax rule" list.
 */
export function TaxRulesCard() {
  const call = useApi();
  const action = useAction({
    invalidate: [['settings', 'tax-rules'], ['invoices']],
    reauth: true,
  });
  const rules = useQuery({
    queryKey: ['settings', 'tax-rules'],
    queryFn: async () =>
      (await call('/settings/tax-rules', { schema: listEnvelope(TaxRule) })).data,
  });
  const [kind, setKind] = useState<Kind>('FOREIGN_VAT');
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [from, setFrom] = useState(today());
  const [reason, setReason] = useState('');
  const vat = kind === 'FOREIGN_VAT';

  const add = (e: SubmitEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await call('/settings/tax-rules', {
        method: 'POST',
        body: {
          kind,
          name: name.trim(),
          ...(vat ? { rate: rate.trim() } : {}),
          effectiveFrom: from,
          reason: reason.trim(),
        },
        schema: dataEnvelope(TaxRule),
      });
      setName('');
      setRate('');
      setReason('');
      return 'Tax rule added. It is now available on invoices.';
    });
  };
  const retire = (r: Rule) => {
    void action.run(async () => {
      await call(`/settings/tax-rules/${r.id}/retire`, {
        method: 'POST',
        body: {},
        schema: dataEnvelope(TaxRule),
      });
      return `${r.key} retired. Existing invoices keep it.`;
    });
  };
  const custom = (rules.data ?? []).filter((r) => r.jurisdiction !== 'IN_GST');

  return (
    <Card className="mt-6">
      <CardTitle>Exempt and VAT tax rules</CardTitle>
      <p className="mt-1 text-caption text-muted-foreground">
        For non-GST and international invoices. Choose the rule on each invoice line under
        &ldquo;Tax rule&rdquo;. GST rules are managed separately.
      </p>
      <NoticeBanner notice={action.notice ?? action.errorNotice()} />
      {custom.length > 0 && (
        <ul className="mt-3 divide-y divide-border" aria-label="Exempt and VAT rules">
          {custom.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium">{r.key}</span>{' '}
                <span className="text-caption text-muted-foreground">
                  · {KIND_OF[r.jurisdiction]} · {r.summary} · from {r.effectiveFrom}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <StatusChip tone={r.status === 'APPROVED' ? 'success' : 'neutral'}>
                  {r.status === 'APPROVED' ? 'Active' : 'Retired'}
                </StatusChip>
                {r.editable && (
                  <Button
                    size="sm"
                    variant="secondary"
                    pending={action.pending}
                    onClick={() => {
                      retire(r);
                    }}
                  >
                    Retire
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={add}>
        <SelectField
          className="sm:col-span-2"
          label="Type"
          value={kind}
          options={KINDS}
          onChange={(e) => {
            setKind(e.target.value as Kind);
          }}
        />
        <p className="text-caption text-muted-foreground sm:col-span-2">
          {KINDS.find((k) => k.value === kind)?.hint}
        </p>
        <FormField
          label="Name"
          hint={vat ? 'e.g. UK VAT 20' : 'e.g. Export exempt'}
          required
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        {vat && (
          <FormField
            label="Rate (%)"
            inputMode="decimal"
            required
            value={rate}
            onChange={(e) => {
              setRate(e.target.value);
            }}
          />
        )}
        <FormField
          label="Applies from"
          type="date"
          required
          value={from}
          onChange={(e) => {
            setFrom(e.target.value);
          }}
        />
        <FormField
          className="sm:col-span-2"
          label="Why this rule applies"
          hint="Kept with the rule for your records."
          required
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
        <div className="sm:col-span-2">
          <Button type="submit" pending={action.pending}>
            Add tax rule
          </Button>
        </div>
      </form>
    </Card>
  );
}
