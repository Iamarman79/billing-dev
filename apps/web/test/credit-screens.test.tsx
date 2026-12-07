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

/** IMP-27 S-12 credit note screens (release scope v1) against a mocked API. */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const INV = '00000000-0000-4000-8000-0000000000f1';
const ITEM = '00000000-0000-4000-8000-0000000000f2';
const CN = '00000000-0000-4000-8000-0000000000c9';
const ME = '00000000-0000-4000-8000-0000000000ee';
const OTHER = '00000000-0000-4000-8000-0000000000aa';
const T0 = '2026-12-03T06:00:00.000Z';

const creditable = {
  invoiceId: INV,
  currency: 'INR',
  lines: [
    {
      invoiceItemId: ITEM,
      position: 1,
      description: 'Design',
      quantity: '4',
      taxable: '10000.00',
      remainingQuantity: '3',
      remainingTaxable: '7500.00',
      taxes: [
        { code: 'CGST', rate: '9', amount: '900.00', remaining: '675.00' },
        { code: 'SGST', rate: '9', amount: '900.00', remaining: '675.00' },
      ],
    },
  ],
};
const credit = (over: Record<string, unknown> = {}) => ({
  id: CN,
  invoice: { id: INV, number: 'INV/26-27/0001' },
  client: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Acme Synthetic' },
  currency: 'INR',
  state: 'DRAFT',
  revision: 1,
  reason: 'One unit not delivered',
  number: null,
  issueDate: null,
  taxable: '2500.00',
  taxTotal: '450.00',
  total: '2950.00',
  applied: '0.00',
  unapplied: '0.00',
  createdBy: { id: OTHER, name: 'Fin One' },
  approvedBy: null,
  issuedAt: null,
  lines: [
    {
      id: '00000000-0000-4000-8000-0000000000d1',
      invoiceItemId: ITEM,
      position: 1,
      description: 'Design',
      quantity: '1',
      taxable: '2500.00',
      taxTotal: '450.00',
      total: '2950.00',
      taxes: [
        { code: 'CGST', rate: '9', amount: '225.00' },
        { code: 'SGST', rate: '9', amount: '225.00' },
      ],
    },
  ],
  createdAt: T0,
  updatedAt: T0,
  ...over,
});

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

describe('New credit note (S-12)', () => {
  it('shows what remains per line and sends the chosen quantity with a reason', async () => {
    const calls = mockApi((path, method) => {
      if (path === `/invoices/${INV}/creditable`) return ok(creditable);
      if (path === '/credit-notes' && method === 'POST') return ok(credit(), 201);
      if (path === `/credit-notes/${CN}`) return ok(credit());
      return {
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'No', fields: [] }, requestId: REQ },
      };
    });
    const router = renderAt(`/credit-notes/new?invoiceId=${INV}`);
    expect(await screen.findByText(/Can still credit 3 of 4/)).toBeTruthy();
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save draft' });
    expect(save.disabled).toBe(true); // nothing chosen yet
    await userEvent.type(screen.getByLabelText('Quantity to credit'), '1');
    await userEvent.type(screen.getByLabelText(/Reason/), 'One unit not delivered');
    await userEvent.click(save);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/credit-notes/${CN}`);
    });
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      invoiceId: INV,
      reason: 'One unit not delivered',
      lines: [{ invoiceItemId: ITEM, quantity: '1' }],
    });
  });
});

describe('Credit note detail (S-12)', () => {
  it('only administrators approve, including credit notes they prepared (M02c)', async () => {
    mockApi(() => ok(credit({ createdBy: { id: ME, name: 'Me' } })));
    renderAt(`/credit-notes/${CN}`);
    expect(await screen.findByText('Waiting for approval')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    cleanup();
    renderAt(`/credit-notes/${CN}`, 'ADMIN');
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Approve' })).disabled,
    ).toBe(false);
  });

  it('an administrator approves; issuing asks for confirmation; unapplied credit is explained', async () => {
    let state = credit();
    const calls = mockApi((path, method) => {
      if (path === `/credit-notes/${CN}/approve` && method === 'POST') {
        state = credit({ state: 'APPROVED', approvedBy: { id: ME, name: 'Me' } });
        return ok(state);
      }
      if (path === `/credit-notes/${CN}/issue` && method === 'POST') {
        state = credit({
          state: 'ISSUED',
          number: 'CN/26-27/0001',
          issueDate: '2026-12-03',
          applied: '1800.00',
          unapplied: '1150.00',
        });
        return ok(state);
      }
      return ok(state);
    });
    renderAt(`/credit-notes/${CN}`, 'ADMIN');
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Issue credit note' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue credit note' }));
    expect(await screen.findByRole('heading', { name: 'CN/26-27/0001', level: 1 })).toBeTruthy();
    expect(screen.getByText(/is unapplied client credit/)).toBeTruthy();
    const issue = calls.find((c) => c.path.endsWith('/issue'));
    expect(issue?.body).toEqual({ expectedRevision: 1 });
  });

  it('is not reachable for staff', async () => {
    mockApi(() => ok(credit()));
    renderAt(`/credit-notes/${CN}`, 'STAFF');
    expect(await screen.findByRole('heading', { name: 'Access denied', level: 1 })).toBeTruthy();
  });
});
