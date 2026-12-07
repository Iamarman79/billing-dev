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

/** IMP-35 S-14 reports screen (release scope v1) against a mocked API. */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const INV = '00000000-0000-4000-8000-0000000000f1';

interface Call {
  path: string;
  method: string;
  body: unknown;
}
type Reply = { status: number; json: unknown } | { status: number; file: string; name: string };
function mockApi(handler: (path: string, method: string, body: unknown) => Reply) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const path = input.slice(input.indexOf('/api/v1') + 7);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ path, method, body });
      const r = handler(path, method, body);
      return Promise.resolve(
        'json' in r
          ? new Response(JSON.stringify(r.json), {
              status: r.status,
              headers: { 'Content-Type': 'application/json' },
            })
          : new Response(r.file, {
              status: r.status,
              headers: {
                'Content-Type': 'text/csv',
                'Content-Disposition': `attachment; filename="${r.name}"`,
              },
            }),
      );
    }),
  );
  return calls;
}
function renderAt(path: string, role: Role = 'FINANCE') {
  const router = createMemoryRouter(buildRoutes('v1'), { initialEntries: [path] });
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

const aging = (over: Record<string, unknown> = {}) => ({
  data: {
    type: 'aging',
    title: 'Receivables aging',
    asOf: '2026-12-07',
    from: null,
    to: null,
    clientId: null,
    currency: null,
    columns: [
      { key: 'number', label: 'Invoice', type: 'text' },
      { key: 'client', label: 'Client', type: 'text' },
      { key: 'currency', label: 'Currency', type: 'text' },
      { key: 'due_date', label: 'Due date', type: 'date' },
      { key: 'balance', label: 'Outstanding', type: 'money' },
      { key: 'd31_60', label: '31–60 days', type: 'money' },
    ],
    rows: [
      {
        number: 'INV/26-27/0001',
        client: 'Acme Synthetic',
        currency: 'INR',
        due_date: '2026-10-20',
        balance: '6800.00',
        d31_60: '6800.00',
      },
    ],
    links: { kind: 'invoice', ids: [INV] },
    rowCount: 1,
    truncated: false,
    totals: [
      {
        number: null,
        client: null,
        currency: 'INR',
        due_date: null,
        balance: '6800.00',
        d31_60: '6800.00',
      },
    ],
    notes: ['Buckets compare the due date with the cutoff. Proposed definition.'],
    generatedAt: '2026-12-07T06:00:00.000Z',
    ...over,
  },
  requestId: REQ,
});

describe('S-14 reports (IMP-35)', () => {
  it('shows aging for a cutoff with totals, notes and a drill-down link to the invoice', async () => {
    const user = userEvent.setup();
    const calls = mockApi((path) =>
      path.startsWith('/reports/aging')
        ? { status: 200, json: aging() }
        : { status: 404, json: {} },
    );
    renderAt('/reports');
    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeTruthy();
    const asOf = screen.getByLabelText(/As of/);
    await user.clear(asOf);
    await user.type(asOf, '2026-12-07');
    await user.click(screen.getByRole('button', { name: 'Show report' }));
    const table = await screen.findByRole('table');
    expect(calls.at(-1)?.path).toBe('/reports/aging?asOf=2026-12-07');
    const link = within(table).getByRole('link', { name: 'INV/26-27/0001' });
    expect(link.getAttribute('href')).toBe(`/invoices/${INV}`);
    expect(within(table).getAllByText(/6,800\.00/).length).toBe(2);
    expect(screen.getByText('Totals')).toBeTruthy();
    expect(screen.getByText(/Proposed definition/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeTruthy();
  });

  it('exports with exactly the applied filters and saves the file', async () => {
    const user = userEvent.setup();
    const created = vi.fn(() => 'blob:report');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }),
    );
    const clicks = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const calls = mockApi((path, method) => {
      if (method === 'POST')
        return { status: 200, file: 'Row,Invoice\r\n', name: 'aging_2026-12-07.csv' };
      return path.startsWith('/reports/aging')
        ? { status: 200, json: aging() }
        : { status: 404, json: {} };
    });
    renderAt('/reports');
    await user.type(await screen.findByLabelText(/Currency/), 'inr');
    await user.click(screen.getByRole('button', { name: 'Show report' }));
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => {
      expect(clicks).toHaveBeenCalled();
    });
    const get = calls.find((c) => c.method === 'GET' && c.path.startsWith('/reports/'));
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.path).toBe('/reports/aging/export');
    const params = Object.fromEntries(new URLSearchParams(get?.path.split('?')[1]));
    expect(post?.body).toEqual({ format: 'csv', ...params });
    expect(params.currency).toBe('INR');
    expect(created).toHaveBeenCalled();
    clicks.mockRestore();
  });

  it('period reports send from/to; a statement needs a client; API errors are shown', async () => {
    const user = userEvent.setup();
    const calls = mockApi(() => ({
      status: 422,
      json: {
        error: { code: 'VALIDATION_FAILED', message: 'Some fields are invalid.', fields: [] },
        requestId: REQ,
      },
    }));
    renderAt('/reports');
    const select = await screen.findByLabelText('Report');
    await user.selectOptions(select, 'client-statement');
    await user.click(screen.getByRole('button', { name: 'Show report' }));
    expect(screen.getByText('Choose a client for a statement.')).toBeTruthy();
    expect(calls.filter((c) => c.path.startsWith('/reports'))).toEqual([]);

    await user.selectOptions(select, 'billing-summary');
    expect(screen.getByLabelText('From')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show report' }));
    expect(await screen.findByText('The report could not be loaded')).toBeTruthy();
    expect(calls.at(-1)?.path).toMatch(
      /^\/reports\/billing-summary\?from=\d{4}-04-01&to=\d{4}-\d{2}-\d{2}$/,
    );
  });

  it('viewers see only reports without payments and cannot export; staff are denied', async () => {
    const user = userEvent.setup();
    mockApi((path) =>
      path.startsWith('/reports/aging')
        ? { status: 200, json: aging() }
        : { status: 404, json: {} },
    );
    renderAt('/reports', 'VIEWER');
    const select = await screen.findByLabelText('Report');
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.getAttribute('value'));
    expect(options).toEqual(['aging', 'tax-summary', 'service-analysis']);
    await user.click(screen.getByRole('button', { name: 'Show report' }));
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
    cleanup();
    renderAt('/reports', 'STAFF');
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Reports' })).toBeNull();
    });
  });
});
