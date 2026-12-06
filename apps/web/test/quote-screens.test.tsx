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

/** IMP-29 S-06 quotation screens (release scope v1) against a mocked API. */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const INV = '00000000-0000-4000-8000-0000000000f1';
const Q = '00000000-0000-4000-8000-0000000000b9';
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

const quote = (over: Record<string, unknown> = {}) => ({
  id: Q,
  number: 'QT/26-27/0001',
  client: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Acme Synthetic' },
  state: 'SHARED',
  revision: 2,
  registrationId: '00000000-0000-4000-8000-0000000000b1',
  quoteDate: '2026-12-01',
  validUntil: '2026-12-31',
  currency: 'INR',
  mode: null,
  placeOfSupply: null,
  notes: null,
  lines: [
    {
      position: 1,
      serviceId: null,
      description: 'Design',
      sacHsn: null,
      unit: null,
      quantity: '4',
      unitPrice: '2500',
      discount: null,
      taxProfileId: null,
    },
  ],
  totals: {
    gross: '10000.00',
    lineDiscount: '0.00',
    documentDiscount: '0.00',
    taxable: '10000.00',
    taxTotal: '1800.00',
    rounding: '0.00',
    total: '11800.00',
    taxBreakdown: [{ code: 'IGST', rate: '18', amount: '1800.00' }],
  },
  sharedAt: T0,
  acceptance: null,
  declinedReason: null,
  invoiceId: null,
  versions: [
    {
      revision: 2,
      quoteDate: '2026-12-01',
      validUntil: '2026-12-31',
      sharedAt: T0,
      total: '11800.00',
    },
    {
      revision: 1,
      quoteDate: '2026-11-20',
      validUntil: '2026-12-20',
      sharedAt: T0,
      total: '9440.00',
    },
  ],
  createdBy: 'Sam Staff',
  updatedAt: T0,
  ...over,
});

describe('Quotation detail (S-06)', () => {
  it('records acceptance of the exact current revision, then converts to a draft invoice', async () => {
    let state = quote();
    const calls = mockApi((path, method, body) => {
      if (path === `/quotations/${Q}/accept` && method === 'POST') {
        const b = body as { revision: number; acceptedOn: string; reference: string };
        state = quote({
          state: 'ACCEPTED',
          acceptance: {
            revision: b.revision,
            acceptedOn: b.acceptedOn,
            reference: b.reference,
            recordedBy: 'Me',
          },
        });
        return ok(state);
      }
      if (path === `/quotations/${Q}/convert` && method === 'POST') {
        state = quote({ state: 'CONVERTED', invoiceId: INV, acceptance: state.acceptance });
        return ok(state);
      }
      return ok(state);
    });
    const router = renderAt(`/quotations/${Q}`, 'STAFF');
    await userEvent.click(await screen.findByRole('button', { name: 'Record acceptance' }));
    const dialog = await screen.findByRole('dialog', { name: 'Record acceptance of revision 2' });
    await userEvent.type(within(dialog).getByLabelText(/Evidence/), 'PO-4471');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Record acceptance' }));
    expect(await screen.findByText(/Revision 2 accepted/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/accept'))?.body).toMatchObject({
      revision: 2,
      reference: 'PO-4471',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Convert to invoice' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/invoices/${INV}/edit`);
    });
  });

  it('shows revisions, and an expired quote cannot be accepted', async () => {
    mockApi(() => ok(quote({ state: 'EXPIRED' })));
    renderAt(`/quotations/${Q}`, 'FINANCE');
    expect(await screen.findByText('This quotation has expired')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record acceptance' })).toBeNull();
    expect(screen.getByText('Revisions (2)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Revise' })).toBeTruthy();
  });

  it('viewers have no access', async () => {
    mockApi(() => ok(quote()));
    renderAt(`/quotations/${Q}`, 'VIEWER');
    expect(await screen.findByRole('heading', { name: 'Access denied', level: 1 })).toBeTruthy();
  });
});
