import { Dashboard, dataEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Screen } from '../app/screens.js';
import { useSession } from '../app/session.js';
import { Card, CardTitle } from '../components/ui/card.js';
import { PageHeader, ScreenMeta } from '../components/ui/page-header.js';
import { StatusChip } from '../components/ui/status-chip.js';
import { formatMoney } from '../lib/format.js';
import { formatDateTime, useApi } from '../lib/use-api.js';
import { SystemStatusCard } from './system-status.js';

const METRICS = [
  { key: 'billed', label: 'Billed', hint: 'Issued this financial year' },
  { key: 'collected', label: 'Collected', hint: 'Payments applied this financial year' },
  { key: 'outstanding', label: 'Outstanding', hint: 'Still due on issued invoices' },
  { key: 'overdue', label: 'Overdue', hint: 'Past the due date' },
] as const;

/**
 * S-03 Dashboard (IMP-23; SR-09): ledger figures per currency (never mixed). A figure
 * that can't be loaded says "Not available", never ₹0 (UXD §06).
 */
export function DashboardPage(props: { screen: Screen }) {
  const { session } = useSession();
  const call = useApi();
  const live = session?.kind === 'authenticated';
  const d = useQuery({
    queryKey: ['dashboard'],
    enabled: live,
    queryFn: async () => (await call('/dashboard', { schema: dataEnvelope(Dashboard) })).data,
  });
  const data = d.data;
  return (
    <>
      <PageHeader
        title="Dashboard"
        meta={
          <ScreenMeta id={props.screen.id}>
            {data === undefined
              ? 'Your billing at a glance.'
              : `Financial year ${data.financialYear}, as of ${data.asOf}.`}
          </ScreenMeta>
        }
      />
      <p className="mb-4">Welcome, {session?.user.name ?? ''}.</p>
      {data === undefined || data.currencies.length === 0 ? (
        <ul
          aria-label="Financial overview"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          {METRICS.map((m) => (
            <li key={m.key}>
              <Card className="h-full">
                <h2 className="text-label font-medium text-muted-foreground">{m.label}</h2>
                <p className="mt-2 text-h2 font-semibold">
                  {data === undefined ? 'Not available' : 'Nothing yet'}
                </p>
                <p className="text-caption text-muted-foreground">
                  {data === undefined
                    ? live
                      ? d.isPending
                        ? 'Loading…'
                        : 'The figures could not be loaded.'
                      : 'Sign in with a real account to see figures.'
                    : 'No invoices issued yet.'}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        data.currencies.map((c) => (
          <section key={c.currency} aria-label={`${c.currency} overview`} className="mb-6">
            {data.currencies.length > 1 && (
              <h2 className="mb-2 text-h3 font-semibold">{c.currency}</h2>
            )}
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {METRICS.map((m) => (
                <li key={m.key}>
                  <Card className="h-full">
                    <h3 className="text-label font-medium text-muted-foreground">{m.label}</h3>
                    <p className="mt-2 text-h2 font-semibold tabular-nums">
                      {formatMoney(c[m.key], c.currency)}
                    </p>
                    <p className="text-caption text-muted-foreground">
                      {m.key === 'overdue'
                        ? `${String(c.overdueCount)} invoice${c.overdueCount === 1 ? '' : 's'} past due`
                        : m.hint}
                    </p>
                  </Card>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {data !== undefined && (
        <div className="mt-2 grid gap-6 lg:grid-cols-2">
          <Card>
            <CardTitle>Needs attention</CardTitle>
            <ul className="mt-3 grid gap-2">
              <li>
                <Link className="underline" to="/invoices?state=PENDING_APPROVAL">
                  {data.work.awaitingApproval} awaiting approval
                </Link>
              </li>
              <li>
                <Link className="underline" to="/invoices?state=APPROVED">
                  {data.work.readyToIssue} approved, ready to issue
                </Link>
              </li>
              <li>
                <Link className="underline" to="/invoices?state=DRAFT">
                  {data.work.drafts} drafts
                </Link>
              </li>
              {data.work.pdfFailed > 0 && (
                <li className="text-destructive">
                  {data.work.pdfFailed} PDF{data.work.pdfFailed === 1 ? '' : 's'} failed to generate
                </li>
              )}
            </ul>
          </Card>
          <Card>
            <CardTitle>Recent invoices</CardTitle>
            {data.recent.length === 0 ? (
              <p className="mt-2 text-muted-foreground">No invoices yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {data.recent.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <Link
                        className="font-medium text-primary underline-offset-2 hover:underline"
                        to={`/invoices/${r.id}`}
                      >
                        {r.number ?? 'Draft'}
                      </Link>{' '}
                      <span className="text-caption text-muted-foreground">
                        {r.clientName ?? '—'} · {formatDateTime(r.updatedAt)}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {r.total !== null && r.currency !== null && (
                        <span className="tabular-nums">{formatMoney(r.total, r.currency)}</span>
                      )}
                      <StatusChip tone="neutral">
                        {r.state.replace('_', ' ').toLowerCase()}
                      </StatusChip>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
      <div className="mt-6">
        <SystemStatusCard />
      </div>
    </>
  );
}
