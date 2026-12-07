// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReauthProvider } from '../src/app/reauth.js';
import { buildRoutes } from '../src/app/router.js';
import type { Role } from '../src/app/screens.js';
import { SessionProvider, fixtureSession } from '../src/app/session.js';

/** IMP-32 S-13 recurring schedule screens (release scope v1) against a mocked API. */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const INV = '00000000-0000-4000-8000-0000000000f1';
const S = '00000000-0000-4000-8000-0000000000a9';
const OCC = '00000000-0000-4000-8000-0000000000a8';
const ME = '00000000-0000-4000-8000-0000000000ee';
const T0 = '2026-12-03T06:00:00.000Z';

const ok = (data: unknown, status = 200) => ({ status, body: { data, requestId: REQ } });
interface Call {
  path: string;
  method: string;
  body: unknown;
}
function mockApi(
  handler: (path: string, method: string, body: unknown) => { status: number; body: unknown },
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const path = input.slice(input.indexOf('/api/v1') + 7);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ path, method, body });
      const res = handler(path, method, body);
      return Promise.resolve(
        new Response(JSON.stringify(res.body), {
          status: res.status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }),
  );
  return calls;
}
function renderAt(path: string, role: Role = 'FINANCE') {
  const router = createMemoryRouter(buildRoutes('v1'), { initialEntries: [path] });
  const session = { ...fixtureSession(role), user: { ...fixtureSession(role).user, id: ME } };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SessionProvider initial={session}>
        <ReauthProvider>
          <RouterProvider router={router} />
        </ReauthProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return router;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const schedule = (over: Record<string, unknown> = {}) => ({
  id: S,
  name: 'Acme retainer',
  client: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Acme Synthetic' },
  registrationId: '00000000-0000-4000-8000-0000000000b1',
  state: 'ACTIVE',
  revision: 2,
  intervalUnit: 'MONTH',
  intervalCount: 1,
  anchorDay: 31,
  timezone: 'Asia/Kolkata',
  startDate: '2026-10-31',
  endDate: null,
  nextRunDate: '2026-12-31',
  upcoming: ['2026-12-31', '2027-01-31', '2027-02-28'],
  currency: 'INR',
  mode: null,
  placeOfSupply: null,
  termsDays: 15,
  notes: null,
  lines: [
    {
      position: 1,
      serviceId: null,
      description: 'Retainer',
      sacHsn: null,
      unit: null,
      quantity: '1',
      unitPrice: '50000',
      discount: null,
      taxProfileId: null,
    },
  ],
  occurrences: [
    {
      id: OCC,
      scheduledDate: '2026-11-30',
      scheduleRevision: 2,
      status: 'REVIEW',
      attempts: 0,
      errorCode: 'MISSED_RUN',
      errorSummary: 'Not generated on 2026-11-30; check whether this period should still be billed',
      invoiceId: null,
      invoiceState: null,
      updatedAt: T0,
    },
  ],
  createdBy: 'Fin Ance',
  updatedAt: T0,
  ...over,
});

describe('Recurring schedules (S-13)', () => {
  it('lists schedules with cadence, time zone, next run and review count', async () => {
    mockApi(() => ({
      status: 200,
      body: {
        nextCursor: null,
        requestId: REQ,
        data: [
          {
            id: S,
            name: 'Acme retainer',
            clientName: 'Acme Synthetic',
            state: 'ACTIVE',
            revision: 2,
            intervalUnit: 'MONTH',
            intervalCount: 3,
            timezone: 'Asia/Kolkata',
            nextRunDate: '2026-12-31',
            currency: 'INR',
            attention: 1,
            updatedAt: T0,
          },
        ],
      },
    }));
    renderAt('/recurring');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Acme retainer' })).toBeTruthy();
    expect(within(table).getByText('Quarterly')).toBeTruthy();
    expect(within(table).getByText('Asia/Kolkata')).toBeTruthy();
    expect(within(table).getByText('Active')).toBeTruthy();
    expect(within(table).getByText('1 need review')).toBeTruthy();
  });

  it('a missed date is shown for review; preparing it uses one idempotent request', async () => {
    let state = schedule();
    const calls = mockApi((path, method) => {
      if (path === `/recurring/${S}/occurrences/${OCC}/retry` && method === 'POST') {
        state = schedule({
          occurrences: [
            {
              ...schedule().occurrences[0],
              status: 'DRAFT_CREATED',
              attempts: 1,
              errorCode: null,
              errorSummary: null,
              invoiceId: INV,
              invoiceState: 'DRAFT',
            },
          ],
        });
        return ok(state);
      }
      return ok(state);
    });
    renderAt(`/recurring/${S}`);
    expect(await screen.findByText('1 date needs review')).toBeTruthy();
    expect(screen.getByText('Needs review')).toBeTruthy();
    expect(screen.getByText(/last day in shorter months/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Upcoming dates' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull(); // active: pause first
    await userEvent.click(screen.getByRole('button', { name: 'Prepare draft' }));
    expect(await screen.findByRole('link', { name: 'Open invoice (draft)' })).toBeTruthy();
    const retry = calls.filter((c) => c.path.endsWith('/retry'));
    expect(retry).toHaveLength(1);
  });

  it('skipping a date asks for a reason', async () => {
    const calls = mockApi((path) =>
      path.endsWith('/skip')
        ? ok(schedule({ occurrences: [{ ...schedule().occurrences[0], status: 'SKIPPED' }] }))
        : ok(schedule()),
    );
    renderAt(`/recurring/${S}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Skip' }));
    const dialog = await screen.findByRole('dialog', { name: 'Skip this date?' });
    await userEvent.type(within(dialog).getByRole('textbox'), 'Contract paused for a month');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Skip date' }));
    await waitFor(() => {
      expect(calls.find((c) => c.path.endsWith('/skip'))?.body).toEqual({
        reason: 'Contract paused for a month',
      });
    });
  });

  it('a paused schedule can be resumed or edited, and cannot prepare drafts', async () => {
    const calls = mockApi((path) =>
      path.endsWith('/resume') ? ok(schedule()) : ok(schedule({ state: 'PAUSED' })),
    );
    renderAt(`/recurring/${S}`);
    expect(await screen.findByText('Paused')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Prepare draft' })).toHaveProperty('disabled', true);
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => {
      expect(calls.find((c) => c.path.endsWith('/resume'))?.body).toEqual({ expectedRevision: 2 });
    });
  });

  it('staff and viewers have no access', async () => {
    mockApi(() => ok(schedule()));
    renderAt(`/recurring/${S}`, 'STAFF');
    expect(await screen.findByRole('heading', { name: 'Access denied', level: 1 })).toBeTruthy();
    cleanup();
    renderAt('/recurring', 'VIEWER');
    expect(await screen.findByRole('heading', { name: 'Access denied', level: 1 })).toBeTruthy();
  });
});
