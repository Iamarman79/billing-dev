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

/** IMP-22 payments screens (SR-08). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const INV = '00000000-0000-4000-8000-0000000000f1';
const PAY = '00000000-0000-4000-8000-0000000000p1'.replace('p', 'a');
const T0 = '2026-12-03T06:00:00.000Z';
const payment = (over: Record<string, unknown> = {}) => ({
  id: PAY,
  client: { id: CLIENT, name: 'Acme Synthetic' },
  amount: '5000.00',
  currency: 'INR',
  paymentDate: '2026-12-01',
  method: 'UPI',
  methodDetail: null,
  reference: 'UTR1',
  allocated: '3000.00',
  available: '2000.00',
  reversed: false,
  reversal: null,
  recordedBy: 'Fin',
  createdAt: T0,
  allocations: [
    {
      id: '00000000-0000-4000-8000-0000000000b1',
      invoiceId: INV,
      invoiceNumber: 'INV/26-27/0001',
      kind: 'APPLY',
      amount: '3000.00',
      effectiveDate: '2026-12-01',
    },
  ],
  possibleDuplicates: [],
  ...over,
});
const ok = (data: unknown, status = 200) => ({ status, body: { data, requestId: REQ } });

function mockApi(
  handler: (path: string, method: string, body: unknown) => { status: number; body: unknown },
) {
  const calls: { path: string; method: string; body: unknown; headers: Record<string, string> }[] =
    [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const path = input.slice(input.indexOf('/api/v1') + 7);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ path, method, body, headers: (init?.headers ?? {}) as Record<string, string> });
      const res =
        path === '/currencies'
          ? ok([{ code: 'INR', name: 'Indian rupee', minorUnits: 2, enabled: true }])
          : handler(path, method, body);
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
  const router = createMemoryRouter(buildRoutes('mvp'), { initialEntries: [path] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SessionProvider initial={fixtureSession(role)}>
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

describe('Record payment (S-11)', () => {
  it('lists open invoices for the client and records with allocations and an idempotency key', async () => {
    const user = userEvent.setup();
    const calls = mockApi((path, method) => {
      if (path.startsWith('/clients?'))
        return {
          status: 200,
          body: {
            data: [
              {
                id: CLIENT,
                name: 'Acme Synthetic',
                country: 'IN',
                taxStatus: 'UNREGISTERED',
                taxId: null,
                defaultCurrency: 'INR',
                defaultTermsDays: 15,
                archived: false,
                revision: 1,
              },
            ],
            nextCursor: null,
            requestId: REQ,
          },
        };
      if (path.startsWith('/invoices?'))
        return {
          status: 200,
          body: {
            data: [
              {
                id: INV,
                state: 'ISSUED',
                revision: 3,
                number: 'INV/26-27/0001',
                clientName: 'Acme Synthetic',
                currency: 'INR',
                issueDate: '2026-11-01',
                dueDate: '2026-11-15',
                total: '10000.00',
                balance: '7000.00',
                collection: 'PARTIALLY_PAID',
                overdue: true,
                updatedAt: T0,
              },
            ],
            nextCursor: null,
            requestId: REQ,
          },
        };
      if (method === 'POST') return ok(payment(), 201);
      return ok(payment());
    });
    const router = renderAt('/payments/new');
    await user.click(await screen.findByRole('button', { name: /Acme Synthetic/ }));
    expect(await screen.findByText(/₹7,000.00 to pay · overdue/)).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /Amount received/ }), '5000');
    await user.type(screen.getByRole('textbox', { name: /Reference/ }), 'UTR1');
    await user.click(screen.getByRole('button', { name: 'Full' }));
    await user.clear(screen.getByRole('textbox', { name: /Apply to INV/ }));
    await user.type(screen.getByRole('textbox', { name: /Apply to INV/ }), '3000');
    await user.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/payments/${PAY}`);
    });
    const post = calls.find((c) => c.method === 'POST' && c.path === '/payments');
    expect(post?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(post?.body).toMatchObject({
      clientId: CLIENT,
      amount: '5000',
      currency: 'INR',
      method: 'BANK',
      reference: 'UTR1',
      allocations: [{ invoiceId: INV, amount: '3000' }],
    });
  });
});

describe('Payment detail (S-11)', () => {
  it('shows unapplied money and reverses only with a reason', async () => {
    const user = userEvent.setup();
    let reversed = false;
    const after = payment({
      reversed: true,
      available: '0.00',
      allocated: '0.00',
      reversal: { effectiveDate: '2026-12-03', reason: 'Bounced', actor: 'Fin' },
    });
    const calls = mockApi((_p, method) => {
      if (method === 'POST') reversed = true;
      return ok(reversed ? after : payment());
    });
    renderAt(`/payments/${PAY}`);
    expect(await screen.findByText('₹2,000.00')).toBeTruthy(); // unapplied
    await user.click(screen.getByRole('button', { name: 'Reverse payment' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Reverse payment' })).toHaveProperty(
      'disabled',
      true,
    );
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Bounced');
    await user.click(within(dialog).getByRole('button', { name: 'Reverse payment' }));
    expect(await screen.findByText(/Reversed on/)).toBeTruthy();
    expect(calls.find((c) => c.path === `/payments/${PAY}/reverse`)?.body).toEqual({
      reason: 'Bounced',
    });
  });

  it('is hidden from staff', async () => {
    mockApi(() => ok(payment()));
    renderAt('/payments', 'STAFF');
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Access denied');
  });
});
