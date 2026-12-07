import {
  Recurring,
  RecurringRunResult,
  RecurringSummary,
  dataEnvelope,
  listEnvelope,
} from '@billing/validation';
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
 * S-13 recurring invoices (IMP-32; SR-13; WF-09; UXD S-13): schedule list, editor and
 * detail with next dates, generated drafts and runs that need review. Schedules only
 * ever prepare DRAFT invoices; issuing stays the normal approval flow.
 */
type ScheduleDto = z.output<typeof Recurring>;
type State = ScheduleDto['state'];
type OccurrenceStatus = ScheduleDto['occurrences'][number]['status'];
type Unit = ScheduleDto['intervalUnit'];

const STATE: Record<State, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  ACTIVE: { label: 'Active', tone: 'success' },
  PAUSED: { label: 'Paused', tone: 'attention' },
  ARCHIVED: { label: 'Archived', tone: 'neutral' },
};
const OCCURRENCE: Record<OccurrenceStatus, { label: string; tone: StatusTone }> = {
  PENDING: { label: 'Pending', tone: 'info' },
  DRAFT_CREATED: { label: 'Draft created', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'error' },
  REVIEW: { label: 'Needs review', tone: 'attention' },
  SKIPPED: { label: 'Skipped', tone: 'neutral' },
};
const UNIT_LABEL: Record<Unit, [string, string]> = {
  DAY: ['day', 'days'],
  WEEK: ['week', 'weeks'],
  MONTH: ['month', 'months'],
  YEAR: ['year', 'years'],
};
/** Common business time zones; the server accepts any valid IANA zone. */
const TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Los_Angeles',
  'Australia/Sydney',
];

export function cadenceText(unit: Unit, count: number): string {
  if (unit === 'MONTH' && count === 3) return 'Quarterly';
  if (count === 1) return { DAY: 'Daily', WEEK: 'Weekly', MONTH: 'Monthly', YEAR: 'Yearly' }[unit];
  return `Every ${String(count)} ${UNIT_LABEL[unit][1]}`;
}

export function RecurringPage() {
  const call = useApi();
  const { session } = useSession();
  const action = useAction({ invalidate: [['recurring'], ['invoices']] });
  const list = useQuery({
    queryKey: ['recurring', 'list'],
    queryFn: async () =>
      (await call('/recurring', { schema: listEnvelope(RecurringSummary) })).data,
  });
  const canGenerate = hasPermission(session, 'invoice.create');
  return (
    <>
      <PageHeader
        title="Recurring invoices"
        meta={
          <ScreenMeta id="S-13">
            Schedules prepare draft invoices on their dates. Nothing is issued automatically.
          </ScreenMeta>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {canGenerate && (
              <Button
                variant="secondary"
                pending={action.pending}
                onClick={() => {
                  void action.run(async () => {
                    const r = await call('/recurring/run', {
                      method: 'POST',
                      body: {},
                      schema: dataEnvelope(RecurringRunResult),
                    });
                    const d = r.data;
                    return `Due drafts prepared: ${String(d.created)} created, ${String(d.review)} need review, ${String(d.failed)} failed.`;
                  });
                }}
              >
                Prepare due drafts now
              </Button>
            )}
            <Button asChild>
              <Link to="/recurring/new">
                <Plus aria-hidden="true" />
                New schedule
              </Link>
            </Button>
          </div>
        }
      />
      <NoticeBanner notice={action.notice ?? action.errorNotice()} />
      {list.isPending && <Skeleton className="h-40 w-full" />}
      {list.isError && (
        <InlineAlert tone="error" title="Schedules could not be loaded">
          {describeError(list.error)}
        </InlineAlert>
      )}
      {list.isSuccess && list.data.length === 0 && (
        <EmptyState title="No recurring schedules yet" />
      )}
      {list.isSuccess && list.data.length > 0 && (
        <section aria-label="Recurring schedules table" className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-left">
            <thead className="text-label text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">Schedule</th>
                <th className="py-2 pr-3 font-medium">Client</th>
                <th className="py-2 pr-3 font-medium">Cadence</th>
                <th className="py-2 pr-3 font-medium">Next run</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id} className="border-t border-border">
                  <td className="py-2 pr-3">
                    <Link
                      className="text-primary underline underline-offset-2"
                      to={`/recurring/${s.id}`}
                    >
                      {s.name}
                    </Link>
                  </td>
                  <td className="py-2 pr-3">{s.clientName}</td>
                  <td className="py-2 pr-3">
                    {cadenceText(s.intervalUnit, s.intervalCount)}
                    <span className="block text-caption text-muted-foreground">{s.timezone}</span>
                  </td>
                  <td className="py-2 pr-3">
                    {s.nextRunDate === null ? '—' : formatDate(s.nextRunDate)}
                  </td>
                  <td className="py-2">
                    <span className="flex flex-wrap gap-1">
                      <StatusChip tone={STATE[s.state].tone}>{STATE[s.state].label}</StatusChip>
                      {s.attention > 0 && (
                        <StatusChip tone="attention">{`${String(s.attention)} need review`}</StatusChip>
                      )}
                    </span>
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
  name: string;
  client: { id: string; name: string } | null;
  registrationId: string;
  intervalUnit: Unit;
  intervalCount: string;
  anchorDay: string;
  timezone: string;
  startDate: string;
  endDate: string;
  currency: string;
  termsDays: string;
  notes: string;
  lines: Line[];
}
const emptyLine = (): Line => ({ description: '', quantity: '1', unitPrice: '', taxProfileId: '' });

function formOf(s: ScheduleDto): Form {
  return {
    name: s.name,
    client: s.client,
    registrationId: s.registrationId,
    intervalUnit: s.intervalUnit,
    intervalCount: String(s.intervalCount),
    anchorDay: s.anchorDay === null ? '' : String(s.anchorDay),
    timezone: s.timezone,
    startDate: s.startDate,
    endDate: s.endDate ?? '',
    currency: s.currency,
    termsDays: String(s.termsDays),
    notes: s.notes ?? '',
    lines: s.lines.map((l) => ({
      description: l.description ?? '',
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxProfileId: l.taxProfileId ?? '',
    })),
  };
}

const toInt = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN);

function ScheduleForm(props: { existing?: ScheduleDto }) {
  const call = useApi();
  const navigate = useNavigate();
  const options = useInvoiceOptions();
  const action = useAction({ invalidate: [['recurring']] });
  const [form, setForm] = useState<Form>(
    props.existing === undefined
      ? {
          name: '',
          client: null,
          registrationId: '',
          intervalUnit: 'MONTH',
          intervalCount: '1',
          anchorDay: '',
          timezone: 'Asia/Kolkata',
          startDate: todayInIndia(),
          endDate: '',
          currency: 'INR',
          termsDays: '30',
          notes: '',
          lines: [emptyLine()],
        }
      : formOf(props.existing),
  );
  const errors = fieldErrors(action.error);
  const registrations = options.data?.registrations ?? [];
  const rules = options.data?.taxRules ?? [];
  const regValue = form.registrationId === '' ? (registrations[0]?.id ?? '') : form.registrationId;
  const monthly = form.intervalUnit === 'MONTH' || form.intervalUnit === 'YEAR';
  const setLine = (i: number, next: Partial<Line>) => {
    setForm({ ...form, lines: form.lines.map((l, j) => (j === i ? { ...l, ...next } : l)) });
  };
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void action.run(async () => {
      const body = {
        name: form.name.trim(),
        clientId: form.client?.id ?? '',
        registrationId: regValue,
        intervalUnit: form.intervalUnit,
        intervalCount: toInt(form.intervalCount),
        ...(monthly && form.anchorDay.trim() !== '' ? { anchorDay: toInt(form.anchorDay) } : {}),
        timezone: form.timezone,
        startDate: form.startDate,
        ...(form.endDate === '' ? {} : { endDate: form.endDate }),
        currency: form.currency,
        termsDays: toInt(form.termsDays),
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
          ? await call('/recurring', {
              method: 'POST',
              headers: { 'Idempotency-Key': crypto.randomUUID() },
              body,
              schema: dataEnvelope(Recurring),
            })
          : await call(`/recurring/${props.existing.id}`, {
              method: 'PATCH',
              body: { ...body, expectedRevision: props.existing.revision },
              schema: dataEnvelope(Recurring),
            });
      void navigate(`/recurring/${res.data.id}`);
      return 'Schedule saved.';
    });
  };
  return (
    <form onSubmit={submit} className="grid gap-6" noValidate>
      <NoticeBanner notice={action.errorNotice()} />
      <Card className="min-w-0">
        <CardTitle>Schedule</CardTitle>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <FormField
            label="Name"
            hint="For your team, e.g. “Acme monthly retainer”."
            value={form.name}
            error={errors.name}
            onChange={(e) => {
              setForm({ ...form, name: e.target.value });
            }}
          />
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
            label="Payment terms (days)"
            inputMode="numeric"
            value={form.termsDays}
            error={errors.termsDays}
            onChange={(e) => {
              setForm({ ...form, termsDays: e.target.value });
            }}
          />
        </div>
        {errors.clientId !== undefined && (
          <p className="mt-2 text-destructive">{errors.clientId}</p>
        )}
      </Card>
      <Card className="min-w-0">
        <CardTitle>Cadence</CardTitle>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          <FormField
            label="Every"
            inputMode="numeric"
            value={form.intervalCount}
            error={errors.intervalCount}
            onChange={(e) => {
              setForm({ ...form, intervalCount: e.target.value });
            }}
          />
          <SelectField
            label="Unit"
            value={form.intervalUnit}
            onChange={(e) => {
              setForm({ ...form, intervalUnit: e.target.value as Unit });
            }}
            options={[
              { value: 'DAY', label: 'Days' },
              { value: 'WEEK', label: 'Weeks' },
              { value: 'MONTH', label: 'Months' },
              { value: 'YEAR', label: 'Years' },
            ]}
          />
          {monthly && (
            <FormField
              label="Day of month"
              hint="Optional. 29–31 use the last day of shorter months."
              inputMode="numeric"
              value={form.anchorDay}
              error={errors.anchorDay}
              onChange={(e) => {
                setForm({ ...form, anchorDay: e.target.value });
              }}
            />
          )}
          <FormField
            label="Start date"
            type="date"
            value={form.startDate}
            error={errors.startDate}
            onChange={(e) => {
              setForm({ ...form, startDate: e.target.value });
            }}
          />
          <FormField
            label="End date"
            hint="Optional. The schedule archives itself after its last date."
            type="date"
            value={form.endDate}
            error={errors.endDate}
            onChange={(e) => {
              setForm({ ...form, endDate: e.target.value });
            }}
          />
          <SelectField
            label="Time zone"
            value={form.timezone}
            onChange={(e) => {
              setForm({ ...form, timezone: e.target.value });
            }}
            options={(TIMEZONES.includes(form.timezone)
              ? TIMEZONES
              : [form.timezone, ...TIMEZONES]
            ).map((z) => ({ value: z, label: z }))}
          />
        </div>
        <p className="mt-2 text-caption text-muted-foreground">
          The time zone decides which calendar day a run belongs to.
        </p>
        {errors.timezone !== undefined && (
          <p className="mt-2 text-destructive">{errors.timezone}</p>
        )}
      </Card>
      <Card className="min-w-0">
        <CardTitle>Lines</CardTitle>
        <p className="mt-1 text-caption text-muted-foreground">
          Copied into each draft. Tax is worked out on the draft and checked again before issue.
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
          hint="Copied onto each draft invoice."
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
            to={props.existing === undefined ? '/recurring' : `/recurring/${props.existing.id}`}
          >
            Cancel
          </Link>
        </Button>
        <Button type="submit" pending={action.pending} disabled={form.client === null}>
          Save schedule
        </Button>
      </div>
    </form>
  );
}

export function NewRecurringPage() {
  return (
    <>
      <PageHeader
        title="New recurring schedule"
        meta={<ScreenMeta id="S-13">Prepares draft invoices on a schedule.</ScreenMeta>}
      />
      <ScheduleForm />
    </>
  );
}

function useSchedule(id: string) {
  const call = useApi();
  return useQuery({
    queryKey: ['recurring', 'detail', id],
    queryFn: async () => (await call(`/recurring/${id}`, { schema: dataEnvelope(Recurring) })).data,
  });
}

export function EditRecurringPage() {
  const { scheduleId = '' } = useParams();
  const schedule = useSchedule(scheduleId);
  return (
    <>
      <PageHeader
        title="Change recurring schedule"
        meta={<ScreenMeta id="S-13">Only draft or paused schedules can be changed.</ScreenMeta>}
      />
      {schedule.isPending && <Skeleton className="h-64 w-full" />}
      {schedule.isError && (
        <InlineAlert tone="error" title="This schedule could not be loaded">
          {describeError(schedule.error)}
        </InlineAlert>
      )}
      {schedule.isSuccess && <ScheduleForm existing={schedule.data} />}
    </>
  );
}

export function RecurringDetailPage() {
  const { scheduleId = '' } = useParams();
  const call = useApi();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const schedule = useSchedule(scheduleId);
  const action = useAction({ invalidate: [['recurring'], ['invoices']] });
  const [skipping, setSkipping] = useState<string | null>(null);
  const header = (
    <PageHeader title="Recurring schedule" meta={<ScreenMeta id="S-13">Schedule</ScreenMeta>} />
  );
  if (schedule.isPending)
    return (
      <>
        {header}
        <Skeleton className="h-64 w-full" />
      </>
    );
  if (schedule.isError)
    return (
      <>
        {header}
        <InlineAlert tone="error" title="This schedule could not be loaded">
          {describeError(schedule.error)}
        </InlineAlert>
      </>
    );
  const s = schedule.data;
  const canGenerate = hasPermission(session, 'invoice.create');
  const post = async (path: string, body: unknown, key?: string) => {
    const res = await call(`/recurring/${s.id}/${path}`, {
      method: 'POST',
      ...(key === undefined ? {} : { headers: { 'Idempotency-Key': key } }),
      body,
      schema: dataEnvelope(Recurring),
    });
    queryClient.setQueryData(['recurring', 'detail', s.id], res.data);
    return res.data;
  };
  const command = (path: string, message: string) => {
    void action.run(async () => {
      await post(path, { expectedRevision: s.revision });
      return message;
    });
  };
  const attention = s.occurrences.filter((o) => o.status === 'FAILED' || o.status === 'REVIEW');
  return (
    <>
      <PageHeader
        title={s.name}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <ScreenMeta id="S-13">
              {s.client.name} · {cadenceText(s.intervalUnit, s.intervalCount)} · {s.timezone}
            </ScreenMeta>
            <StatusChip tone={STATE[s.state].tone}>{STATE[s.state].label}</StatusChip>
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {s.state === 'DRAFT' && (
              <Button
                pending={action.pending}
                onClick={() => {
                  command('activate', 'Schedule active. Drafts will be prepared on each date.');
                }}
              >
                Activate
              </Button>
            )}
            {s.state === 'ACTIVE' && (
              <Button
                variant="secondary"
                pending={action.pending}
                onClick={() => {
                  command('pause', 'Schedule paused. No drafts are prepared while paused.');
                }}
              >
                Pause
              </Button>
            )}
            {s.state === 'PAUSED' && (
              <Button
                pending={action.pending}
                onClick={() => {
                  command('resume', 'Schedule resumed from its next date.');
                }}
              >
                Resume
              </Button>
            )}
            {(s.state === 'DRAFT' || s.state === 'PAUSED') && (
              <Button asChild variant="secondary">
                <Link to={`/recurring/${s.id}/edit`}>Edit</Link>
              </Button>
            )}
            {s.state !== 'ARCHIVED' && (
              <Button
                variant="secondary"
                pending={action.pending}
                onClick={() => {
                  command('archive', 'Schedule archived. Drafts already prepared are kept.');
                }}
              >
                Archive
              </Button>
            )}
          </div>
        }
      />
      {skipping === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      <InlineAlert tone="info" title="Drafts only" className="mb-4">
        Each date prepares a draft invoice for review. It is submitted, approved and issued the
        normal way: nothing is sent or issued automatically.
      </InlineAlert>
      {s.state === 'ACTIVE' && (
        <p className="mb-4 text-caption text-muted-foreground">
          To change the lines or cadence, pause the schedule first.
        </p>
      )}
      {attention.length > 0 && (
        <InlineAlert
          tone="warning"
          title={`${String(attention.length)} date${attention.length === 1 ? '' : 's'} need${attention.length === 1 ? 's' : ''} review`}
          className="mb-4"
        >
          A missed or failed date is never filled in silently. Prepare its draft, or skip it with a
          reason.
        </InlineAlert>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card className="min-w-0">
          <CardTitle>Prepared drafts and runs</CardTitle>
          {s.occurrences.length === 0 ? (
            <p className="mt-2 text-muted-foreground">No dates have run yet.</p>
          ) : (
            <section aria-label="Schedule runs" className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[34rem] text-left">
                <thead className="text-label text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Details</th>
                    <th className="py-2 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {s.occurrences.map((o) => (
                    <tr key={o.id} className="border-t border-border align-top">
                      <td className="py-2 pr-3">{formatDate(o.scheduledDate)}</td>
                      <td className="py-2 pr-3">
                        <StatusChip tone={OCCURRENCE[o.status].tone}>
                          {OCCURRENCE[o.status].label}
                        </StatusChip>
                      </td>
                      <td className="py-2 pr-3 break-words">
                        {o.invoiceId !== null ? (
                          <Link
                            className="text-primary underline underline-offset-2"
                            to={`/invoices/${o.invoiceId}`}
                          >
                            Open invoice
                            {o.invoiceState === null ? '' : ` (${o.invoiceState.toLowerCase()})`}
                          </Link>
                        ) : (
                          (o.errorSummary ?? '—')
                        )}
                        {o.attempts > 1 && (
                          <span className="block text-caption text-muted-foreground">
                            {o.attempts} attempts
                          </span>
                        )}
                      </td>
                      <td className="py-2">
                        {(o.status === 'FAILED' || o.status === 'REVIEW') && (
                          <span className="flex flex-wrap justify-end gap-2">
                            {canGenerate && (
                              <Button
                                size="sm"
                                pending={action.pending}
                                disabled={s.state !== 'ACTIVE'}
                                onClick={() => {
                                  void action.run(async () => {
                                    await post(
                                      `occurrences/${o.id}/retry`,
                                      {},
                                      crypto.randomUUID(),
                                    );
                                    return `Draft prepared for ${formatDate(o.scheduledDate)}.`;
                                  });
                                }}
                              >
                                Prepare draft
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                action.reset();
                                setSkipping(o.id);
                              }}
                            >
                              Skip
                            </Button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </Card>
        <Card>
          <CardTitle>Dates</CardTitle>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">Next run</dt>
            <dd>{s.nextRunDate === null ? '—' : formatDate(s.nextRunDate)}</dd>
            <dt className="text-muted-foreground">Started</dt>
            <dd>{formatDate(s.startDate)}</dd>
            <dt className="text-muted-foreground">Ends</dt>
            <dd>{s.endDate === null ? 'No end date' : formatDate(s.endDate)}</dd>
            <dt className="text-muted-foreground">Terms</dt>
            <dd>{s.termsDays} days</dd>
            {s.anchorDay !== null && (
              <>
                <dt className="text-muted-foreground">Day of month</dt>
                <dd>
                  {s.anchorDay}
                  {s.anchorDay > 28 ? ' (last day in shorter months)' : ''}
                </dd>
              </>
            )}
          </dl>
          {s.upcoming.length > 0 && (
            <>
              <h3 className="mt-4 font-medium">Upcoming</h3>
              <ol className="mt-1 grid gap-1 text-caption" aria-label="Upcoming dates">
                {s.upcoming.map((d) => (
                  <li key={d}>{formatDate(d)}</li>
                ))}
              </ol>
            </>
          )}
          <h3 className="mt-4 font-medium">Each draft</h3>
          <ul className="mt-1 grid gap-1 text-caption">
            {s.lines.map((l) => (
              <li key={l.position}>
                {l.description ?? 'Line'} · {l.quantity} × {formatMoney(l.unitPrice, s.currency)}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <ReasonDialog
        open={skipping !== null}
        title="Skip this date?"
        description="No draft is prepared for this date. The reason is kept in the activity log."
        button="Skip date"
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setSkipping(null);
        }}
        onSubmit={(reason) => {
          void action
            .run(async () => {
              await post(`occurrences/${skipping ?? ''}/skip`, { reason });
              return 'Date skipped.';
            })
            .then((ok) => {
              if (ok) setSkipping(null);
            });
        }}
      />
    </>
  );
}
