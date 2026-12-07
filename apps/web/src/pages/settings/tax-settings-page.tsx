import { InternationalPolicyCard } from './international-policy-card.js';
import { TaxRulesCard } from './tax-rules-card.js';
import {
  CompanySettings,
  Currency,
  GSTIN_MESSAGES,
  TaxRegistration,
  dataEnvelope,
  gstinProblem,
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
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { StatusChip, type StatusTone } from '../../components/ui/status-chip.js';
import { fieldErrors } from '../../lib/errors.js';
import { formatDate, todayInIndia } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { ReadinessPanel, SETTINGS_KEYS, SettingsNav, useRegistrations } from './settings-shared.js';

type Registration = z.infer<typeof TaxRegistration>;
type Dialogs =
  { kind: 'add' } | { kind: 'approve'; reg: Registration } | { kind: 'retire'; reg: Registration };

const STATUS: Record<Registration['status'], { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Draft', tone: 'attention' },
  APPROVED: { label: 'Approved', tone: 'success' },
  RETIRED: { label: 'Retired', tone: 'neutral' },
};

/** S-17 Tax and currencies (IMP-10/IMP-08): GST registrations and enabled currencies. */
export function TaxSettingsPage() {
  const call = useApi();
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const action = useAction({ invalidate: SETTINGS_KEYS, reauth: true });
  const registrations = useRegistrations();
  const currencies = useQuery({
    queryKey: ['settings', 'currencies'],
    queryFn: async () =>
      (await call('/settings/currencies', { schema: dataEnvelope(z.array(Currency)) })).data,
  });
  const company = useQuery({
    queryKey: ['settings', 'company'],
    queryFn: async () =>
      (await call('/settings/company', { schema: dataEnvelope(CompanySettings) })).data,
  });

  const open = (next: Dialogs) => {
    action.reset();
    setDialog(next);
  };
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
  const dialogError =
    action.error !== null && Object.keys(errors).length === 0 ? action.errorNotice() : null;
  const base = company.data?.baseCurrency;
  const transition = (
    reg: Registration,
    to: 'approve' | 'retire',
    body: object,
    message: string,
  ) => {
    save(message, () =>
      call(`/settings/registrations/${reg.id}/${to}`, {
        method: 'POST',
        body: { expectedRevision: reg.revision, ...body },
        schema: dataEnvelope(TaxRegistration),
      }),
    );
  };

  return (
    <>
      <PageHeader
        title="Tax and currencies"
        meta={
          <ScreenMeta id="S-17">
            Your GST registrations and the currencies you invoice in. Administrators only.
          </ScreenMeta>
        }
        action={
          <Button
            onClick={() => {
              open({ kind: 'add' });
            }}
          >
            <Plus aria-hidden="true" />
            Add registration
          </Button>
        }
      />
      <SettingsNav />
      <ReadinessPanel />
      <InternationalPolicyCard />
      <TaxRulesCard />
      {dialog === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}

      <div className="grid gap-6">
        <Card>
          <CardTitle>Tax registrations</CardTitle>
          <p className="mt-1 text-caption text-muted-foreground">
            A registration is used for invoices only after it is approved. Approved registrations
            can’t be edited, only retired, so issued invoices stay correct.
          </p>
          {registrations.isPending && <Skeleton className="mt-3 h-24 w-full" />}
          {registrations.data?.length === 0 && (
            <div className="mt-3">
              <EmptyState title="No registrations yet">
                Add your GSTIN to start invoicing.
              </EmptyState>
            </div>
          )}
          <ul className="mt-3 divide-y divide-border">
            {(registrations.data ?? []).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {r.label}
                    <StatusChip tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusChip>
                  </p>
                  <p className="text-caption text-muted-foreground">
                    <span className="font-mono">{r.taxId ?? 'Unregistered'}</span> ·{' '}
                    {r.registrationKey} · from {formatDate(r.validFrom)}
                    {r.validTo === null ? '' : ` to ${formatDate(r.validTo)}`}
                  </p>
                </div>
                {r.status === 'DRAFT' && (
                  <Button
                    size="sm"
                    aria-label={`Approve ${r.label}`}
                    onClick={() => {
                      open({ kind: 'approve', reg: r });
                    }}
                  >
                    Approve
                  </Button>
                )}
                {r.status === 'APPROVED' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Retire ${r.label}`}
                    onClick={() => {
                      open({ kind: 'retire', reg: r });
                    }}
                  >
                    Retire
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardTitle>Currencies</CardTitle>
          <p className="mt-1 text-caption text-muted-foreground">
            Only enabled currencies can be chosen for clients, services and invoices.
          </p>
          {company.data !== undefined && currencies.data !== undefined && (
            <BaseCurrency
              key={company.data.revision}
              current={company.data.baseCurrency}
              options={currencies.data.filter((c) => c.enabled)}
              pending={action.pending}
              onSave={(code) => {
                const c = company.data;
                save(`Base currency is now ${code}.`, () =>
                  call('/settings/company', {
                    method: 'PATCH',
                    body: {
                      timezone: c.timezone,
                      baseCurrency: code,
                      expectedRevision: c.revision,
                    },
                    schema: dataEnvelope(CompanySettings),
                  }),
                );
              }}
            />
          )}
          <ul className="mt-3 divide-y divide-border">
            {(currencies.data ?? []).map((c) => (
              <li key={c.code} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span>
                  <span className="font-mono font-medium">{c.code}</span> {c.name}
                  {c.code === base && <span className="text-muted-foreground"> (base)</span>}
                </span>
                <span className="flex items-center gap-2">
                  <StatusChip tone={c.enabled ? 'success' : 'neutral'}>
                    {c.enabled ? 'Enabled' : 'Disabled'}
                  </StatusChip>
                  {c.code !== base && (
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`${c.enabled ? 'Disable' : 'Enable'} ${c.code}`}
                      onClick={() => {
                        save(`${c.code} ${c.enabled ? 'disabled' : 'enabled'}.`, () =>
                          call(`/settings/currencies/${c.code}`, {
                            method: 'PATCH',
                            body: { enabled: !c.enabled },
                            schema: dataEnvelope(Currency),
                          }),
                        );
                      }}
                    >
                      {c.enabled ? 'Disable' : 'Enable'}
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {dialog?.kind === 'add' && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setDialog(null);
          }}
          title="Add tax registration"
          description="It is saved as a draft. Check the details, then approve it to use it on invoices."
        >
          <NoticeBanner notice={dialogError} />
          <RegistrationForm
            pending={action.pending}
            errors={errors}
            onSubmit={(body) => {
              save(`${body.label} saved as a draft.`, () =>
                call('/settings/registrations', {
                  method: 'POST',
                  body,
                  schema: dataEnvelope(TaxRegistration),
                }),
              );
            }}
          />
        </Dialog>
      )}

      {dialog?.kind === 'approve' && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setDialog(null);
          }}
          title={`Approve ${dialog.reg.label}?`}
          description={`GSTIN ${dialog.reg.taxId ?? '—'}, valid from ${formatDate(dialog.reg.validFrom)}. Once approved it can’t be edited, only retired. Check the GSTIN against your registration certificate.`}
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
                transition(dialog.reg, 'approve', {}, `${dialog.reg.label} approved.`);
              }}
            >
              Approve registration
            </Button>
          </div>
        </Dialog>
      )}

      {dialog?.kind === 'retire' && (
        <RetireDialog
          reg={dialog.reg}
          pending={action.pending}
          error={errors.validTo}
          notice={dialogError}
          onClose={() => {
            setDialog(null);
          }}
          onRetire={(validTo) => {
            transition(dialog.reg, 'retire', { validTo }, `${dialog.reg.label} retired.`);
          }}
        />
      )}
    </>
  );
}

function BaseCurrency(props: {
  current: string;
  options: readonly { code: string; name: string }[];
  pending: boolean;
  onSave: (code: string) => void;
}) {
  const [code, setCode] = useState(props.current);
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-3"
      onSubmit={(e: SubmitEvent) => {
        e.preventDefault();
        props.onSave(code);
      }}
    >
      <SelectField
        label="Base (reporting) currency"
        options={props.options.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))}
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
        }}
      />
      <Button
        type="submit"
        variant="secondary"
        pending={props.pending}
        disabled={code === props.current}
      >
        Change base currency
      </Button>
    </form>
  );
}

interface RegistrationBody {
  registrationKey: string;
  label: string;
  jurisdiction: 'IN_GST' | 'UNREGISTERED';
  taxId?: string;
  stateCode?: string;
  country: string;
  validFrom: string;
}

function RegistrationForm(props: {
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (body: RegistrationBody) => void;
}) {
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [jurisdiction, setJurisdiction] = useState<'IN_GST' | 'UNREGISTERED'>('IN_GST');
  const [taxId, setTaxId] = useState('');
  const [validFrom, setValidFrom] = useState(todayInIndia());
  const gst = jurisdiction === 'IN_GST';
  const clean = taxId.trim().toUpperCase();
  const problem = gst && clean.length >= 15 ? gstinProblem(clean) : null;
  const state = clean.slice(0, 2);
  const e = props.errors;
  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(ev: SubmitEvent) => {
        ev.preventDefault();
        props.onSubmit({
          registrationKey: (key.trim() === ''
            ? label.trim().replace(/[^A-Za-z0-9]+/g, '-')
            : key.trim()
          )
            .toUpperCase()
            .slice(0, 64),
          label: label.trim(),
          jurisdiction,
          ...(gst ? { taxId: clean, stateCode: state } : {}),
          country: 'IN',
          validFrom,
        });
      }}
    >
      <FormField
        label="Name"
        hint="e.g. Maharashtra head office"
        required
        value={label}
        error={e.label}
        onChange={(ev) => {
          setLabel(ev.target.value);
        }}
      />
      <SelectField
        label="Type"
        options={[
          { value: 'IN_GST', label: 'GST registered (India)' },
          { value: 'UNREGISTERED', label: 'Not GST registered' },
        ]}
        value={jurisdiction}
        onChange={(ev) => {
          setJurisdiction(ev.target.value as 'IN_GST' | 'UNREGISTERED');
        }}
      />
      {gst && (
        <FormField
          label="GSTIN"
          required
          autoComplete="off"
          spellCheck={false}
          maxLength={15}
          value={taxId}
          hint={
            clean.length >= 2 && problem === null
              ? `State code ${state} is taken from the GSTIN.`
              : '15 characters, e.g. 27AAPFU0939F1ZV'
          }
          error={problem === null ? (e.taxId ?? e.stateCode) : GSTIN_MESSAGES[problem]}
          onChange={(ev) => {
            setTaxId(ev.target.value);
          }}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Valid from"
          type="date"
          required
          value={validFrom}
          error={e.validFrom}
          onChange={(ev) => {
            setValidFrom(ev.target.value);
          }}
        />
        <FormField
          label="Short code (optional)"
          hint="Used in reports; made from the name if empty"
          value={key}
          error={e.registrationKey}
          onChange={(ev) => {
            setKey(ev.target.value);
          }}
        />
      </div>
      <Button
        type="submit"
        pending={props.pending}
        disabled={label.trim() === '' || (gst && (clean.length !== 15 || problem !== null))}
      >
        Save as draft
      </Button>
    </form>
  );
}

function RetireDialog(props: {
  reg: Registration;
  pending: boolean;
  error: string | undefined;
  notice: ReturnType<ReturnType<typeof useAction>['errorNotice']>;
  onClose: () => void;
  onRetire: (validTo: string) => void;
}) {
  const [validTo, setValidTo] = useState(todayInIndia());
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      title={`Retire ${props.reg.label}?`}
      description="Invoices dated after the last valid date can’t use this registration. Issued invoices are not changed. This can’t be undone; add a new registration if needed."
    >
      <NoticeBanner notice={props.notice} />
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(e: SubmitEvent) => {
          e.preventDefault();
          props.onRetire(validTo);
        }}
      >
        <FormField
          label="Last valid date"
          type="date"
          required
          min={props.reg.validFrom}
          value={validTo}
          error={props.error}
          onChange={(e) => {
            setValidTo(e.target.value);
          }}
        />
        <Button
          type="submit"
          variant="destructive"
          pending={props.pending}
          disabled={validTo === ''}
        >
          Retire registration
        </Button>
      </form>
    </Dialog>
  );
}
