import {
  BankAccount,
  CompanySettings,
  type CompanyVersion,
  dataEnvelope,
} from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { z } from 'zod';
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
import { StatusChip } from '../../components/ui/status-chip.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { optional } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { formatDateTime, useApi } from '../../lib/use-api.js';
import { useCurrencies } from '../clients/client-form.js';
import { ReadinessPanel, SETTINGS_KEYS, SettingsNav } from './settings-shared.js';

type Version = z.infer<typeof CompanyVersion>;

/** S-17 Company settings (IMP-10/IMP-08; SR-02.1): versioned legal details and bank accounts. */
export function CompanySettingsPage() {
  const call = useApi();
  const [dialog, setDialog] = useState<'publish' | 'bank' | null>(null);
  const action = useAction({ invalidate: SETTINGS_KEYS, reauth: true });
  const settings = useQuery({
    queryKey: ['settings', 'company'],
    queryFn: async () =>
      (await call('/settings/company', { schema: dataEnvelope(CompanySettings) })).data,
  });
  const banks = useQuery({
    queryKey: ['settings', 'bank-accounts'],
    queryFn: async () =>
      (await call('/settings/bank-accounts', { schema: dataEnvelope(z.array(BankAccount)) })).data,
  });

  const save = (message: string, fn: () => Promise<unknown>) => {
    void action
      .run(async () => {
        await fn();
        return message;
      })
      .then((ok) => {
        if (ok) setDialog(null);
      });
  };
  const errors = fieldErrors(action.error);
  const s = settings.data;

  return (
    <>
      <PageHeader
        title="Company settings"
        meta={
          <ScreenMeta id="S-17">
            The legal details printed on your documents. Administrators only.
          </ScreenMeta>
        }
      />
      <SettingsNav />
      <ReadinessPanel />
      {dialog === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}

      {settings.isPending && <Skeleton className="h-64 w-full" />}
      {settings.isError && (
        <InlineAlert tone="error" title="Settings could not be loaded">
          {describeError(settings.error)}
        </InlineAlert>
      )}
      {s !== undefined && (
        <div className="grid gap-6">
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle>Company details</CardTitle>
                <p className="mt-1 text-caption text-muted-foreground">
                  {s.current === null
                    ? 'Not published yet.'
                    : `Version ${String(s.current.version)}, published ${formatDateTime(s.current.publishedAt)}. Issued documents keep the version they were issued with.`}
                </p>
              </div>
              {s.draft !== null && <StatusChip tone="attention">Unpublished changes</StatusChip>}
            </div>
            <CompanyForm
              key={`${s.draft?.id ?? 'none'}-${s.draft?.updatedAt ?? ''}`}
              source={s.draft ?? s.current}
              pending={action.pending}
              errors={errors}
              onSave={(body) => {
                save('Draft saved. Publish it to use it on new documents.', () =>
                  call('/settings/company/draft', {
                    method: 'PUT',
                    body,
                    schema: dataEnvelope(CompanySettings),
                  }),
                );
              }}
            />
            {s.draft !== null && (
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <p className="min-w-0 flex-1 text-muted-foreground">
                  Draft version {s.draft.version} is saved but not in use yet.
                </p>
                <Button
                  onClick={() => {
                    action.reset();
                    setDialog('publish');
                  }}
                >
                  Publish version {s.draft.version}
                </Button>
              </div>
            )}
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Bank accounts</CardTitle>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  action.reset();
                  setDialog('bank');
                }}
              >
                <Plus aria-hidden="true" />
                Add bank account
              </Button>
            </div>
            <p className="mt-1 text-caption text-muted-foreground">
              Account numbers are encrypted and only the last four digits are ever shown.
            </p>
            {banks.data?.length === 0 && (
              <div className="mt-3">
                <EmptyState title="No bank accounts yet">
                  Add one to print payment details on invoices.
                </EmptyState>
              </div>
            )}
            <ul className="mt-3 divide-y divide-border">
              {(banks.data ?? []).map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="font-medium">
                      {b.label} <span className="font-mono">{b.maskedAccount}</span>
                    </p>
                    <p className="text-caption text-muted-foreground">
                      {b.bankName} · {b.holder} · {b.ifsc ?? b.swift} · {b.currency}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusChip tone={b.active ? 'success' : 'neutral'}>
                      {b.active ? 'In use' : 'Not in use'}
                    </StatusChip>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`${b.active ? 'Stop using' : 'Use'} ${b.label}`}
                      onClick={() => {
                        save(
                          b.active ? `${b.label} is no longer used.` : `${b.label} is in use.`,
                          () =>
                            call(`/settings/bank-accounts/${b.id}`, {
                              method: 'PATCH',
                              body: { active: !b.active, expectedRevision: b.revision },
                              schema: dataEnvelope(BankAccount),
                            }),
                        );
                      }}
                    >
                      {b.active ? 'Stop using' : 'Use'}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      <Dialog
        open={dialog === 'publish'}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        title={`Publish version ${String(s?.draft?.version ?? '')}?`}
        description="Documents issued from now on use these details. Documents already issued keep the version they were issued with. A published version can’t be edited; later changes become a new version."
      >
        <NoticeBanner notice={action.errorNotice()} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setDialog(null);
            }}
          >
            Cancel
          </Button>
          <Button
            pending={action.pending}
            onClick={() => {
              save('Company details published.', () =>
                call('/settings/company/draft/publish', {
                  method: 'POST',
                  schema: dataEnvelope(CompanySettings),
                }),
              );
            }}
          >
            Publish
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={dialog === 'bank'}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        title="Add bank account"
        description="The account number is encrypted before it is stored, and is never shown again in full."
      >
        {Object.keys(errors).length === 0 && <NoticeBanner notice={action.errorNotice()} />}
        <BankForm
          pending={action.pending}
          errors={errors}
          onSubmit={(body) => {
            save(`${body.label} added.`, () =>
              call('/settings/bank-accounts', {
                method: 'POST',
                body,
                schema: dataEnvelope(BankAccount),
              }),
            );
          }}
        />
      </Dialog>
    </>
  );
}

function CompanyForm(props: {
  source: Version | null;
  pending: boolean;
  errors: Record<string, string>;
  onSave: (body: unknown) => void;
}) {
  const v = props.source;
  const [legalName, setLegalName] = useState(v?.legalName ?? '');
  const [displayName, setDisplayName] = useState(v?.displayName ?? '');
  const [line1, setLine1] = useState(v?.address.line1 ?? '');
  const [line2, setLine2] = useState(v?.address.line2 ?? '');
  const [city, setCity] = useState(v?.address.city ?? '');
  const [state, setState] = useState(v?.address.stateCode ?? '');
  const [postcode, setPostcode] = useState(v?.address.postcode ?? '');
  const [country, setCountry] = useState(v?.country ?? 'IN');
  const [email, setEmail] = useState(v?.email ?? '');
  const [phone, setPhone] = useState(v?.phone ?? '');
  const [website, setWebsite] = useState(v?.website ?? '');
  const e = props.errors;
  const field = (
    label: string,
    value: string,
    set: (v: string) => void,
    error: string | undefined,
    extra: { required?: boolean; type?: string; hint?: string; maxLength?: number } = {},
  ) => (
    <FormField
      label={label}
      value={value}
      error={error}
      {...extra}
      onChange={(ev) => {
        set(extra.maxLength === 2 ? ev.target.value.toUpperCase() : ev.target.value);
      }}
    />
  );
  return (
    <form
      className="mt-4 grid gap-4"
      noValidate
      onSubmit={(ev: SubmitEvent) => {
        ev.preventDefault();
        const c = country.trim().toUpperCase();
        props.onSave({
          legalName: legalName.trim(),
          displayName: optional(displayName),
          address: {
            line1: line1.trim(),
            line2: optional(line2),
            city: city.trim(),
            stateCode: optional(state),
            postcode: optional(postcode),
            country: c,
          },
          country: c,
          email: optional(email),
          phone: optional(phone),
          website: optional(website),
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {field('Legal name', legalName, setLegalName, e.legalName, { required: true })}
        {field('Trading name (optional)', displayName, setDisplayName, e.displayName)}
      </div>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-2 text-label font-semibold">Registered address</legend>
        {field('Address line 1', line1, setLine1, e['address.line1'], { required: true })}
        {field('Address line 2', line2, setLine2, e['address.line2'])}
        {field('City', city, setCity, e['address.city'], { required: true })}
        {field('State code', state, setState, e['address.stateCode'], {
          hint: 'GST state code, e.g. 27',
        })}
        {field('Postcode', postcode, setPostcode, e['address.postcode'])}
        {field('Country code', country, setCountry, e.country ?? e['address.country'], {
          required: true,
          maxLength: 2,
        })}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        {field('Email', email, setEmail, e.email, { type: 'email' })}
        {field('Phone', phone, setPhone, e.phone, { type: 'tel' })}
        {field('Website', website, setWebsite, e.website)}
      </div>
      <div>
        <Button
          type="submit"
          variant="secondary"
          pending={props.pending}
          disabled={legalName.trim() === ''}
        >
          Save draft
        </Button>
      </div>
    </form>
  );
}

function BankForm(props: {
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (body: {
    label: string;
    holder: string;
    bankName: string;
    accountNumber: string;
    ifsc?: string;
    swift?: string;
    currency: string;
  }) => void;
}) {
  const currencies = useCurrencies();
  const [label, setLabel] = useState('');
  const [holder, setHolder] = useState('');
  const [bankName, setBankName] = useState('');
  const [account, setAccount] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [swift, setSwift] = useState('');
  const [currency, setCurrency] = useState('INR');
  const e = props.errors;
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(ev: SubmitEvent) => {
        ev.preventDefault();
        const i = optional(ifsc);
        const s = optional(swift);
        props.onSubmit({
          label: label.trim(),
          holder: holder.trim(),
          bankName: bankName.trim(),
          accountNumber: account.replace(/\s/g, ''),
          ...(i === undefined ? {} : { ifsc: i.toUpperCase() }),
          ...(s === undefined ? {} : { swift: s.toUpperCase() }),
          currency,
        });
      }}
    >
      <FormField
        label="Label"
        hint="e.g. Main INR account"
        required
        value={label}
        error={e.label}
        onChange={(ev) => {
          setLabel(ev.target.value);
        }}
      />
      <FormField
        label="Account holder"
        required
        value={holder}
        error={e.holder}
        onChange={(ev) => {
          setHolder(ev.target.value);
        }}
      />
      <FormField
        label="Bank name"
        required
        value={bankName}
        error={e.bankName}
        onChange={(ev) => {
          setBankName(ev.target.value);
        }}
      />
      <FormField
        label="Account number"
        required
        inputMode="numeric"
        autoComplete="off"
        value={account}
        error={e.accountNumber}
        onChange={(ev) => {
          setAccount(ev.target.value);
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="IFSC"
          hint="Indian accounts"
          value={ifsc}
          error={e.ifsc}
          onChange={(ev) => {
            setIfsc(ev.target.value);
          }}
        />
        <FormField
          label="SWIFT/BIC"
          hint="International payments"
          value={swift}
          error={e.swift}
          onChange={(ev) => {
            setSwift(ev.target.value);
          }}
        />
      </div>
      <SelectField
        label="Currency"
        options={(currencies.data ?? [{ code: 'INR', name: 'INR' }]).map((c) => ({
          value: c.code,
          label: c.code,
        }))}
        value={currency}
        onChange={(ev) => {
          setCurrency(ev.target.value);
        }}
      />
      <Button
        type="submit"
        pending={props.pending}
        disabled={label.trim() === '' || account.trim() === ''}
      >
        Add bank account
      </Button>
    </form>
  );
}
