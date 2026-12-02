import {
  type ClientDetail,
  Currency,
  GSTIN_MESSAGES,
  TAX_STATUSES,
  dataEnvelope,
  gstinProblem,
} from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { type SubmitEvent, useState } from 'react';
import { z } from 'zod';
import { Button } from '../../components/ui/button.js';
import { FormField } from '../../components/ui/form-field.js';
import { SelectField } from '../../components/ui/select-field.js';
import { TextareaField } from '../../components/ui/textarea-field.js';
import { optional } from '../../lib/format.js';
import { useApi } from '../../lib/use-api.js';

type Detail = z.infer<typeof ClientDetail>;
type TaxStatus = (typeof TAX_STATUSES)[number];

export const TAX_STATUS_LABELS: Record<TaxStatus, string> = {
  REGISTERED: 'GST registered',
  UNREGISTERED: 'Unregistered',
  COMPOSITION: 'Composition scheme',
  OVERSEAS: 'Overseas',
  SEZ: 'SEZ unit',
};

/** The editable client fields, exactly as ClientInput expects them. */
export interface ClientFields {
  name: string;
  legalName?: string | undefined;
  country: string;
  taxStatus: TaxStatus;
  taxId?: string | undefined;
  defaultCurrency: string;
  defaultTermsDays: number;
  notes?: string | undefined;
}

/** Enabled currencies for pickers (any signed-in user). */
export function useCurrencies() {
  const call = useApi();
  return useQuery({
    queryKey: ['currencies'],
    queryFn: async () =>
      (await call('/currencies', { schema: dataEnvelope(z.array(Currency)) })).data,
    staleTime: 5 * 60_000,
  });
}

/** Create/edit form for a client (S-04; SR-03). GSTIN mistakes are caught as you type. */
export function ClientForm(props: {
  initial?: Detail;
  submitLabel: string;
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (fields: ClientFields) => void;
}) {
  const i = props.initial;
  const currencies = useCurrencies();
  const [name, setName] = useState(i?.name ?? '');
  const [legalName, setLegalName] = useState(i?.legalName ?? '');
  const [country, setCountry] = useState(i?.country ?? 'IN');
  const [taxStatus, setTaxStatus] = useState<TaxStatus>(i?.taxStatus ?? 'REGISTERED');
  const [taxId, setTaxId] = useState(i?.taxId ?? '');
  const [currency, setCurrency] = useState(i?.defaultCurrency ?? 'INR');
  const [terms, setTerms] = useState(String(i?.defaultTermsDays ?? 15));
  const [notes, setNotes] = useState(i?.notes ?? '');

  const registered = taxStatus === 'REGISTERED';
  const cleanTaxId = taxId.trim().toUpperCase();
  const localGstin =
    registered && country === 'IN' && cleanTaxId.length >= 15 ? gstinProblem(cleanTaxId) : null;
  const currencyOptions = (currencies.data ?? [{ code: currency, name: currency }]).map((c) => ({
    value: c.code,
    label: `${c.code} · ${c.name}`,
  }));

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    props.onSubmit({
      name: name.trim(),
      legalName: optional(legalName),
      country: country.trim().toUpperCase(),
      taxStatus,
      taxId: registered ? optional(cleanTaxId) : undefined,
      defaultCurrency: currency,
      defaultTermsDays: Number(terms),
      notes: optional(notes),
    });
  };

  return (
    <form className="grid gap-4" noValidate onSubmit={submit}>
      <FormField
        label="Client name"
        required
        value={name}
        error={props.errors.name}
        onChange={(e) => {
          setName(e.target.value);
        }}
      />
      <FormField
        label="Legal name (if different)"
        value={legalName}
        error={props.errors.legalName}
        onChange={(e) => {
          setLegalName(e.target.value);
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Country code"
          hint="2 letters, e.g. IN"
          required
          maxLength={2}
          value={country}
          error={props.errors.country}
          onChange={(e) => {
            setCountry(e.target.value.toUpperCase());
          }}
        />
        <SelectField
          label="Tax status"
          options={TAX_STATUSES.map((s) => ({ value: s, label: TAX_STATUS_LABELS[s] }))}
          value={taxStatus}
          onChange={(e) => {
            setTaxStatus(e.target.value as TaxStatus);
          }}
        />
      </div>
      {registered && (
        <FormField
          label={country === 'IN' ? 'GSTIN' : 'Tax ID'}
          required
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          value={taxId}
          hint={country === 'IN' ? '15 characters, e.g. 27AAPFU0939F1ZV' : undefined}
          error={localGstin === null ? props.errors.taxId : GSTIN_MESSAGES[localGstin]}
          onChange={(e) => {
            setTaxId(e.target.value);
          }}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="Default currency"
          options={currencyOptions}
          value={currency}
          onChange={(e) => {
            setCurrency(e.target.value);
          }}
        />
        <FormField
          label="Payment terms (days)"
          type="number"
          inputMode="numeric"
          min={0}
          max={365}
          required
          value={terms}
          error={props.errors.defaultTermsDays}
          onChange={(e) => {
            setTerms(e.target.value);
          }}
        />
      </div>
      {props.errors.defaultCurrency !== undefined && (
        <p className="text-caption text-destructive">{props.errors.defaultCurrency}</p>
      )}
      <TextareaField
        label="Notes (internal)"
        value={notes}
        error={props.errors.notes}
        onChange={(e) => {
          setNotes(e.target.value);
        }}
      />
      <Button type="submit" pending={props.pending} disabled={name.trim() === ''}>
        {props.submitLabel}
      </Button>
    </form>
  );
}
