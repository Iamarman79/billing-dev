import { REPORT_TYPES, Report, type ReportType, dataEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { Link } from 'react-router';
import type { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { useSession } from '../../app/session.js';
import { ClientPicker } from '../../components/pickers/record-pickers.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { ApiRequestError, apiDownload } from '../../lib/api.js';
import { describeError } from '../../lib/errors.js';
import { formatDate, formatMoney, todayInIndia } from '../../lib/format.js';
import { useApi } from '../../lib/use-api.js';

/**
 * S-14 reports (IMP-35; SR-16.1–2; WF-16; UXD S-14): choose a report, set the cutoff or
 * period, client and currency, view totals and rows, drill into permitted records, and
 * export the same filters as CSV or Excel. Figures come from the API (IMP-34); the screen
 * never recomputes them.
 */
type ReportDto = z.output<typeof Report>;
type ClientDto = Parameters<Parameters<typeof ClientPicker>[0]['onSelect']>[0];

export const REPORT_LABELS: Record<ReportType, { label: string; hint: string }> = {
  aging: { label: 'Receivables aging', hint: 'What is owed at a cutoff, by how overdue.' },
  'billing-summary': {
    label: 'Billed and collected',
    hint: 'Billed, credited and cash collected in a period, by client.',
  },
  'tax-summary': { label: 'Tax summary', hint: 'Tax by component and rate, less credit notes.' },
  'client-statement': {
    label: 'Client statement',
    hint: 'One client’s charges, payments and running balance.',
  },
  'service-analysis': { label: 'Sales by service', hint: 'Billed amounts by catalogue service.' },
  'currency-analysis': {
    label: 'Currency and FX',
    hint: 'Each currency with its frozen reporting equivalent.',
  },
};
/** Reports that show payments: only for roles that may read payments (API enforces). */
const NEEDS_PAYMENTS: ReadonlySet<ReportType> = new Set([
  'billing-summary',
  'client-statement',
  'currency-analysis',
]);
const PERIOD: ReadonlySet<ReportType> = new Set(REPORT_TYPES.filter((t) => t !== 'aging'));

interface Filters {
  asOf: string;
  from: string;
  to: string;
  currency: string;
  client: ClientDto | null;
}

function fyStart(date: string): string {
  const y = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) >= 4 ? 0 : 1);
  return `${String(y)}-04-01`;
}

function queryOf(type: ReportType, f: Filters): Record<string, string> {
  const q: Record<string, string> = {};
  if (PERIOD.has(type)) {
    q.from = f.from;
    q.to = f.to;
  } else q.asOf = f.asOf;
  if (f.client !== null) q.clientId = f.client.id;
  if (f.currency !== '') q.currency = f.currency;
  return q;
}

/** Formats a cell for display; exports keep the raw values. */
function display(type: string, value: string | null, currency: string | null): string {
  if (value === null) return '—';
  if (type === 'money') return currency === null ? value : formatMoney(value, currency);
  if (type === 'date') return formatDate(value);
  if (type === 'percent') return `${value}%`;
  return value;
}

export function ReportsPage() {
  const call = useApi();
  const { session, getAccessToken } = useSession();
  const today = todayInIndia();
  const canPayments = hasPermission(session, 'payment.read');
  const canExport = hasPermission(session, 'report.export');
  const available = REPORT_TYPES.filter((t) => canPayments || !NEEDS_PAYMENTS.has(t));
  const [type, setType] = useState<ReportType>('aging');
  const [draft, setDraft] = useState<Filters>({
    asOf: today,
    from: fyStart(today),
    to: today,
    currency: '',
    client: null,
  });
  const [applied, setApplied] = useState<{ type: ReportType; filters: Filters } | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const query = applied === null ? null : queryOf(applied.type, applied.filters);
  const report = useQuery({
    queryKey: ['reports', applied?.type, query],
    enabled: applied !== null,
    queryFn: async () => {
      if (applied === null || query === null) throw new Error('no report');
      const qs = new URLSearchParams(query).toString();
      return (await call(`/reports/${applied.type}?${qs}`, { schema: dataEnvelope(Report) })).data;
    },
  });

  function apply(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setExportError(null);
    if (type === 'client-statement' && draft.client === null) {
      setFormError('Choose a client for a statement.');
      return;
    }
    if (PERIOD.has(type) && draft.from > draft.to) {
      setFormError('The start date must be on or before the end date.');
      return;
    }
    setFormError(null);
    setApplied({ type, filters: draft });
  }

  async function download(format: 'csv' | 'xlsx') {
    if (applied === null || query === null) return;
    setExporting(format);
    setExportError(null);
    try {
      const { blob, filename } = await apiDownload(`/reports/${applied.type}/export`, {
        body: { format, ...query },
        token: await getAccessToken(),
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(
        error instanceof ApiRequestError ? error.message : 'The export could not be prepared.',
      );
    } finally {
      setExporting(null);
    }
  }

  const isPeriod = PERIOD.has(type);
  return (
    <>
      <PageHeader
        title="Reports"
        meta={
          <ScreenMeta id="S-14">
            Every figure uses one cutoff. Exports contain exactly what is shown here.
          </ScreenMeta>
        }
      />
      <Card>
        <form onSubmit={apply} noValidate aria-label="Report filters" className="grid gap-4">
          <SelectField
            label="Report"
            value={type}
            onChange={(e) => {
              setType(e.target.value as ReportType);
            }}
            options={available.map((t) => ({ value: t, label: REPORT_LABELS[t].label }))}
          />
          <p className="-mt-2 text-caption text-muted-foreground">{REPORT_LABELS[type].hint}</p>
          <div className="grid gap-4 md:grid-cols-3">
            {isPeriod ? (
              <>
                <FormField
                  label="From"
                  type="date"
                  value={draft.from}
                  onChange={(e) => {
                    setDraft({ ...draft, from: e.target.value });
                  }}
                />
                <FormField
                  label="To"
                  type="date"
                  value={draft.to}
                  onChange={(e) => {
                    setDraft({ ...draft, to: e.target.value });
                  }}
                />
              </>
            ) : (
              <FormField
                label="As of"
                type="date"
                hint="Balances on this date, counting only entries dated on or before it."
                value={draft.asOf}
                onChange={(e) => {
                  setDraft({ ...draft, asOf: e.target.value });
                }}
              />
            )}
            <FormField
              label="Currency"
              hint="Three letters, e.g. INR. Leave empty for all."
              value={draft.currency}
              maxLength={3}
              autoCapitalize="characters"
              onChange={(e) => {
                setDraft({ ...draft, currency: e.target.value.toUpperCase().trim() });
              }}
            />
          </div>
          <ClientPicker
            selected={draft.client}
            onSelect={(client) => {
              setDraft({ ...draft, client });
            }}
          />
          {formError !== null && <InlineAlert tone="error" title={formError} />}
          <div>
            <Button type="submit">Show report</Button>
          </div>
        </form>
      </Card>

      {applied !== null && (
        <ReportResult
          loading={report.isPending}
          error={report.error}
          report={report.data}
          canExport={canExport}
          exporting={exporting}
          exportError={exportError}
          onExport={(f) => void download(f)}
        />
      )}
    </>
  );
}

function ReportResult(props: {
  loading: boolean;
  error: Error | null;
  report: ReportDto | undefined;
  canExport: boolean;
  exporting: 'csv' | 'xlsx' | null;
  exportError: string | null;
  onExport: (format: 'csv' | 'xlsx') => void;
}) {
  if (props.loading) return <Skeleton className="mt-4 h-40" />;
  if (props.error !== null)
    return (
      <InlineAlert tone="error" title="The report could not be loaded" className="mt-4">
        {describeError(props.error)}
      </InlineAlert>
    );
  const r = props.report;
  if (r === undefined) return null;
  const currencyKey = r.columns.some((c) => c.key === 'currency') ? 'currency' : null;
  const rowCurrency = (row: Record<string, string | null>) =>
    currencyKey === null ? null : (row[currencyKey] ?? null);
  // Reporting-currency columns are in the reporting currency, not the row's.
  const cellCurrency = (key: string, row: Record<string, string | null>) =>
    key.endsWith('_reporting') ? (row.reporting_currency ?? null) : rowCurrency(row);
  const period =
    r.from === null
      ? `As of ${formatDate(r.asOf)}`
      : `${formatDate(r.from)} to ${formatDate(r.to)}`;
  const linkTo = (i: number): string | null => {
    const id = r.links?.ids[i] ?? null;
    if (id === null || r.links === null) return null;
    return r.links.kind === 'invoice' ? `/invoices/${id}` : `/clients/${id}`;
  };

  return (
    <section aria-labelledby="report-title" className="mt-4 grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="report-title" className="text-title font-semibold">
            {r.title}
          </h2>
          <p className="text-caption text-muted-foreground">
            {period}
            {r.currency === null ? '' : ` · ${r.currency}`} · {r.rowCount}{' '}
            {r.rowCount === 1 ? 'row' : 'rows'}
          </p>
        </div>
        {props.canExport && r.rowCount > 0 && (
          <div className="flex flex-wrap gap-2">
            {(['csv', 'xlsx'] as const).map((f) => (
              <Button
                key={f}
                variant="secondary"
                pending={props.exporting === f}
                disabled={props.exporting !== null}
                onClick={() => {
                  props.onExport(f);
                }}
              >
                <Download aria-hidden className="size-4" />
                {f === 'csv' ? 'Download CSV' : 'Download Excel'}
              </Button>
            ))}
          </div>
        )}
      </div>
      {props.exportError !== null && (
        <InlineAlert tone="error" title="Export failed">
          {props.exportError}
        </InlineAlert>
      )}

      {r.totals.length > 0 && (
        <Card>
          <CardTitle>Totals</CardTitle>
          <dl className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            {r.totals.flatMap((t) =>
              r.columns
                .filter((c) => c.type === 'money' && t[c.key] !== null && t[c.key] !== undefined)
                .slice(0, 8)
                .map((c) => (
                  <div key={`${t.currency ?? ''}-${c.key}`}>
                    <dt className="text-caption text-muted-foreground">
                      {c.label}
                      {r.totals.length > 1 ? ` (${t.currency ?? ''})` : ''}
                    </dt>
                    <dd className="text-body font-semibold tabular-nums">
                      {display(c.type, t[c.key] ?? null, cellCurrency(c.key, t))}
                    </dd>
                  </div>
                )),
            )}
          </dl>
        </Card>
      )}

      {r.rows.length === 0 ? (
        <EmptyState title="Nothing to report">
          No entries match these filters. Try another period, client or currency.
        </EmptyState>
      ) : (
        <Card>
          {r.truncated && (
            <InlineAlert tone="info" title={`Showing the first ${String(r.rows.length)} rows`}>
              Totals include all {r.rowCount} rows. Download the export for the full list.
            </InlineAlert>
          )}
          <div
            role="region"
            aria-label={`${r.title} table`}
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[720px] text-left">
              <caption className="sr-only">
                {r.title}, {period}
              </caption>
              <thead className="text-caption text-muted-foreground">
                <tr>
                  {r.columns.map((c) => (
                    <th
                      key={c.key}
                      scope="col"
                      className={`py-2 pr-3 font-medium ${c.type === 'text' || c.type === 'date' ? '' : 'text-right'}`}
                    >
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.rows.map((row, i) => {
                  const to = linkTo(i);
                  return (
                    <tr key={i} className="border-t border-border">
                      {r.columns.map((c, j) => {
                        const text = display(c.type, row[c.key] ?? null, cellCurrency(c.key, row));
                        const numeric = c.type !== 'text' && c.type !== 'date';
                        return (
                          <td
                            key={c.key}
                            className={`py-2 pr-3 break-words ${numeric ? 'text-right tabular-nums' : ''}`}
                          >
                            {j === 0 && to !== null ? (
                              <Link className="text-primary underline" to={to}>
                                {text}
                              </Link>
                            ) : (
                              text
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <details className="text-caption text-muted-foreground">
        <summary className="cursor-pointer">How these figures are calculated</summary>
        <ul className="mt-2 list-disc pl-5">
          {r.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}
