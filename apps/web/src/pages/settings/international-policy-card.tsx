import { InvoicingPolicy, dataEnvelope } from '@billing/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { CheckboxField } from '../../components/ui/checkbox-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';

type Policy = z.output<typeof InvoicingPolicy>;
const STRICT: Policy = {
  internationalTaxRuleRequired: true,
  exportEligibilityRequired: true,
  lutRequired: true,
  statutoryRateRequired: true,
};
const SIMPLE: Policy = {
  internationalTaxRuleRequired: false,
  exportEligibilityRequired: false,
  lutRequired: false,
  statutoryRateRequired: false,
};
const ITEMS: { key: keyof Policy; label: string; hint: string }[] = [
  {
    key: 'internationalTaxRuleRequired',
    label: 'Every line needs an export tax rule',
    hint: 'Off: lines without a rule are invoiced with no Indian tax (outside GST scope).',
  },
  {
    key: 'exportEligibilityRequired',
    label: 'Record why the supply qualifies as an export',
    hint: 'The export-of-services conditions (recipient abroad, paid in foreign currency…).',
  },
  {
    key: 'lutRequired',
    label: 'Zero-tax exports need an approved LUT/bond and declaration',
    hint: 'Off: a zero-rated export can be issued without choosing a LUT.',
  },
  {
    key: 'statutoryRateRequired',
    label: 'Foreign-currency exports need a statutory (GST) exchange rate',
    hint: 'A reporting rate is always required for foreign currency.',
  },
];

/**
 * Settings → International invoices: strict GST-export checks by default; an
 * administrator can relax each one. Never affects GST (domestic) invoices.
 */
export function InternationalPolicyCard() {
  const call = useApi();
  const queryClient = useQueryClient();
  const action = useAction({
    invalidate: [['settings', 'invoicing-policy'], ['invoices']],
    reauth: true,
  });
  const current = useQuery({
    queryKey: ['settings', 'invoicing-policy'],
    queryFn: async () =>
      (await call('/settings/invoicing-policy', { schema: dataEnvelope(InvoicingPolicy) })).data,
  });
  // Unsaved edits only; otherwise the saved policy is shown.
  const [draft, setForm] = useState<Policy | null>(null);
  const form = draft ?? current.data ?? null;
  if (form === null) return null;
  const relaxed = ITEMS.some((i) => !form[i.key]);
  const save = (next: Policy) => {
    void action.run(async () => {
      const res = await call('/settings/invoicing-policy', {
        method: 'PUT',
        body: next,
        schema: dataEnvelope(InvoicingPolicy),
      });
      queryClient.setQueryData(['settings', 'invoicing-policy'], res.data);
      setForm(null);
      return 'International invoice checks saved.';
    });
  };
  return (
    <Card className="mt-6">
      <CardTitle>International invoices</CardTitle>
      <p className="mt-1 text-caption text-muted-foreground">
        Choose how strict invoices to clients outside India are. GST invoices always keep their full
        checks.
      </p>
      <NoticeBanner notice={action.notice ?? action.errorNotice()} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setForm(STRICT);
          }}
        >
          Strict GST export (default)
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            setForm(SIMPLE);
          }}
        >
          Simple foreign invoice
        </Button>
      </div>
      <fieldset className="mt-4 grid gap-3">
        <legend className="sr-only">International invoice checks</legend>
        {ITEMS.map((i) => (
          <CheckboxField
            key={i.key}
            label={i.label}
            hint={i.hint}
            checked={form[i.key]}
            onChange={(e) => {
              setForm({ ...form, [i.key]: e.target.checked });
            }}
          />
        ))}
      </fieldset>
      {relaxed && (
        <InlineAlert tone="warning" title="Check this with your accountant" className="mt-4">
          Relaxed checks let invoices go out without the GST export paperwork. That is fine for
          supplies outside the scope of Indian GST, but zero-rated exports normally need a LUT and a
          declaration. Every change is recorded in Activity.
        </InlineAlert>
      )}
      <div className="mt-4">
        <Button
          pending={action.pending}
          disabled={
            current.data !== undefined && ITEMS.every((i) => form[i.key] === current.data[i.key])
          }
          onClick={() => {
            save(form);
          }}
        >
          Save international checks
        </Button>
      </div>
    </Card>
  );
}
