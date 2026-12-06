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

/** IMP-15 (S-07/08) and IMP-20 (S-09/10) screens against a mocked API (SR-04/06/07). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ID = '00000000-0000-4000-8000-0000000000f1';
const LINE = '00000000-0000-4000-8000-0000000000f2';
const T0 = '2026-12-03T06:00:00.000Z';
const OTHER = '00000000-0000-4000-8000-0000000000aa';

const totals = {
  gross: '10000.00',
  lineDiscount: '0.00',
  documentDiscount: '0.00',
  taxable: '10000.00',
  taxTotal: '1800.00',
  rounding: '0.00',
  total: '11800.00',
  taxBreakdown: [
    { code: 'CGST', rate: '9', amount: '900.00' },
    { code: 'SGST', rate: '9', amount: '900.00' },
  ],
};

function invoice(over: Record<string, unknown> = {}) {
  return {
    id: ID,
    state: 'DRAFT',
    revision: 2,
    client: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Acme Synthetic', archived: false },
    registrationId: '00000000-0000-4000-8000-0000000000b1',
    companyVersionId: '00000000-0000-4000-8000-0000000000d1',
    mode: 'GST',
    currency: 'INR',
    issueDate: '2026-12-03',
    dueDate: '2026-12-18',
    placeOfSupply: '27',
    reverseCharge: null,
    reference: null,
    notes: null,
    documentDiscount: null,
    bankAccountId: null,
    exportAuthorizationId: null,
    reportingRateId: null,
    statutoryRateId: null,
    exportEligibility: null,
    declaration: null,
    createdBy: OTHER,
    createdAt: T0,
    updatedAt: T0,
    number: null,
    paid: null,
    balance: null,
    collection: 'NOT_APPLICABLE',
    overdue: false,
    issuedAt: null,
    cancelledAt: null,
    submittedBy: null,
    history: [],
    pdf: null,
    registration: null,
    lines: [
      {
        id: LINE,
        position: 1,
        serviceId: null,
        description: 'Logo design',
        sacHsn: null,
        unit: null,
        quantity: '1',
        unitPrice: '10000',
        discount: null,
        taxProfileId: '00000000-0000-4000-8000-0000000000e1',
        gross: '10000.00',
        lineDiscount: '0.00',
        allocatedDiscount: '0.00',
        taxable: '10000.00',
        taxTotal: '1800.00',
        lineTotal: '11800.00',
        taxes: [
          { code: 'CGST', rate: '9', taxableBase: '10000.00', amount: '900.00' },
          { code: 'SGST', rate: '9', taxableBase: '10000.00', amount: '900.00' },
        ],
      },
    ],
    totals,
    calculation: { version: 'billing-engine/1', roundingPolicy: 'HALF_UP_COMPONENT' },
    documentType: 'TAX_INVOICE',
    supplyType: 'INTRA_STATE',
    issues: [],
    ...over,
  };
}
const OPTIONS = {
  registrations: [
    {
      id: '00000000-0000-4000-8000-0000000000b1',
      label: 'Maharashtra',
      stateCode: '27',
      gstin: '27AAPFU0939F1ZV',
    },
  ],
  taxRules: [
    {
      id: '00000000-0000-4000-8000-0000000000e1',
      key: 'TEST-GST-18-INTRA',
      version: 1,
      jurisdiction: 'IN_GST',
      treatment: 'TAXABLE',
      summary: 'CGST 9% + SGST 9%',
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
    },
  ],
  bankAccounts: [],
  exportAuthorizations: [],
  exchangeRates: [],
};
const ok = (data: unknown, status = 200) => ({ status, body: { data, requestId: REQ } });
const fail = (status: number, code: string, extra: Record<string, unknown> = {}) => ({
  status,
  body: { error: { code, message: 'Refused', fields: [], ...extra }, requestId: REQ },
});

interface Call {
  path: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}
function mockApi(
  handler: (path: string, method: string, body: unknown) => { status: number; body: unknown },
): Call[] {
  const calls: Call[] = [];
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
          : path === '/invoices/options'
            ? ok(OPTIONS)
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

const ME = '00000000-0000-4000-8000-0000000000ee';
function renderAt(path: string, role: Role = 'FINANCE') {
  const router = createMemoryRouter(buildRoutes('mvp'), { initialEntries: [path] });
  // Real users have UUID ids (the API contract requires them in responses).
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

describe('Invoices list (S-07)', () => {
  it('shows official numbers and server totals; viewers cannot create', async () => {
    mockApi(() => ({
      status: 200,
      body: {
        data: [
          {
            id: ID,
            state: 'ISSUED',
            revision: 3,
            number: 'INV/26-27/0001',
            clientName: 'Acme Synthetic',
            currency: 'INR',
            issueDate: '2026-12-03',
            dueDate: '2026-12-18',
            total: '11800.00',
            balance: '0.00',
            collection: 'PAID',
            overdue: false,
            updatedAt: T0,
          },
        ],
        nextCursor: null,
        requestId: REQ,
      },
    }));
    renderAt('/invoices', 'VIEWER');
    const table = await screen.findByRole('region', { name: 'Invoices table' });
    expect(within(table).getByRole('link', { name: 'INV/26-27/0001' }).getAttribute('href')).toBe(
      `/invoices/${ID}`,
    );
    expect(within(table).getByText('₹11,800.00')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'New invoice' })).toBeNull();
  });
});

describe('New invoice (S-08)', () => {
  it('creates one draft with an idempotency key and opens the editor', async () => {
    const calls = mockApi((path, method) =>
      method === 'POST' ? ok(invoice(), 201) : ok(invoice()),
    );
    const router = renderAt('/invoices/new?clientId=00000000-0000-4000-8000-0000000000c1', 'STAFF');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/invoices/${ID}/edit`);
    });
    const posts = calls.filter((c) => c.method === 'POST' && c.path === '/invoices');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[0]?.body).toEqual({ clientId: '00000000-0000-4000-8000-0000000000c1' });
  });
});

describe('Invoice editor (S-08)', () => {
  it('autosaves the whole draft with its revision and shows server totals', async () => {
    const user = userEvent.setup();
    const calls = mockApi((_p, method) =>
      method === 'PUT'
        ? ok(
            invoice({
              revision: 3,
              lines: [{ ...invoice().lines[0], quantity: '2', lineTotal: '23600.00' }],
              totals: { ...totals, total: '23600.00' },
            }),
          )
        : ok(invoice()),
    );
    renderAt(`/invoices/${ID}/edit`, 'STAFF');
    expect(await screen.findByText('All changes saved')).toBeTruthy();
    expect(screen.getAllByText('₹11,800.00').length).toBeGreaterThan(0);
    const qty = screen.getByRole('textbox', { name: 'Qty' });
    await user.clear(qty);
    await user.type(qty, '2');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await waitFor(
      () => {
        expect(screen.getByText('All changes saved')).toBeTruthy();
      },
      { timeout: 4000 },
    );
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.path).toBe(`/invoices/${ID}`);
    expect(put?.body).toMatchObject({
      expectedRevision: 2,
      clientId: invoice().client.id,
      lines: [{ id: LINE, quantity: '2', unitPrice: '10000' }],
    });
    expect(screen.getAllByText('₹23,600.00').length).toBeGreaterThan(0);
  });

  it('recovers from a concurrent edit without losing work', async () => {
    const user = userEvent.setup();
    let puts = 0;
    const calls = mockApi((_p, method) => {
      if (method !== 'PUT') return ok(invoice());
      puts += 1;
      return puts === 1
        ? fail(409, 'REVISION_CONFLICT', { latestRevision: 5 })
        : ok(invoice({ revision: 6 }));
    });
    renderAt(`/invoices/${ID}/edit`, 'STAFF');
    const desc = await screen.findByRole('textbox', { name: 'Description' });
    await user.type(desc, ' (final)');
    expect(
      await screen.findByText(
        'Someone else saved this draft while you were editing',
        {},
        { timeout: 4000 },
      ),
    ).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Description' }).value).toBe(
      'Logo design (final)',
    ); // kept
    await user.click(screen.getByRole('button', { name: 'Keep mine and save over it' }));
    await waitFor(() => {
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
    });
    expect(calls.filter((c) => c.method === 'PUT')[1]?.body).toMatchObject({ expectedRevision: 5 });
  });

  it('lists what blocks submission and submits only a complete draft', async () => {
    const user = userEvent.setup();
    mockApi(() =>
      ok(
        invoice({
          issues: [
            {
              path: 'lines.0.taxProfileId',
              code: 'required',
              message: 'Choose an approved tax treatment for this line',
            },
          ],
        }),
      ),
    );
    renderAt(`/invoices/${ID}/edit`, 'STAFF');
    expect(await screen.findByText('Before you can submit')).toBeTruthy();
    expect(screen.getAllByText('Choose an approved tax treatment for this line').length).toBe(2); // list + next to the field
    expect(screen.getByRole('button', { name: 'Submit for approval' })).toHaveProperty(
      'disabled',
      true,
    );
    cleanup();
    const calls = mockApi((path, method) =>
      method === 'POST' ? ok(invoice({ state: 'PENDING_APPROVAL' })) : ok(invoice()),
    );
    const router = renderAt(`/invoices/${ID}/edit`, 'STAFF');
    await user.click(await screen.findByRole('button', { name: 'Submit for approval' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/invoices/${ID}`);
    });
    expect(calls.find((c) => c.path === `/invoices/${ID}/submit`)?.body).toEqual({
      expectedRevision: 2,
    });
  });
});

describe('Review (S-09)', () => {
  const pending = (submitter: string) =>
    invoice({ state: 'PENDING_APPROVAL', submittedBy: { id: submitter, name: 'Sam Staff' } });

  it('maker-checker: the preparer sees why they cannot approve', async () => {
    mockApi(() => ok(pending(ME)));
    renderAt(`/invoices/${ID}/review`, 'FINANCE');
    expect(await screen.findByText('You prepared this invoice')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveProperty('disabled', true);
  });

  it('approves the exact revision, or returns it only with a reason', async () => {
    const user = userEvent.setup();
    const calls = mockApi((_p, method) =>
      method === 'POST' ? ok(invoice({ state: 'APPROVED' })) : ok(pending(OTHER)),
    );
    const router = renderAt(`/invoices/${ID}/review`, 'FINANCE');
    await user.click(await screen.findByRole('button', { name: 'Return with a reason' }));
    const dialog = await screen.findByRole('dialog', { name: 'Return to the preparer?' });
    expect(within(dialog).getByRole('button', { name: 'Return to draft' })).toHaveProperty(
      'disabled',
      true,
    );
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/invoices/${ID}`);
    });
    expect(calls.find((c) => c.path === `/invoices/${ID}/approve`)?.body).toEqual({
      expectedRevision: 2,
    });
  });
});

describe('Invoice details (S-10)', () => {
  it('issues with an idempotency key after confirming', async () => {
    const user = userEvent.setup();
    let issued = false;
    const issuedInvoice = invoice({
      state: 'ISSUED',
      number: 'INV/26-27/0001',
      pdf: { documentId: LINE, generation: 1, status: 'QUEUED' },
    });
    const calls = mockApi((_p, method) => {
      if (method === 'POST') issued = true;
      return ok(issued ? issuedInvoice : invoice({ state: 'APPROVED' }));
    });
    renderAt(`/invoices/${ID}`, 'FINANCE');
    await user.click(await screen.findByRole('button', { name: 'Issue invoice' }));
    const dialog = await screen.findByRole('dialog', { name: 'Issue this invoice?' });
    await user.click(within(dialog).getByRole('button', { name: 'Issue invoice' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'INV/26-27/0001' })).toBeTruthy();
    const issue = calls.find((c) => c.path === `/invoices/${ID}/issue`);
    expect(issue?.body).toEqual({ expectedRevision: 2 });
    expect(issue?.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByText('PDF queued')).toBeTruthy();
  });

  it('shows lifecycle, IRP and PDF as separate states and explains a pending registration', async () => {
    mockApi(() =>
      ok(
        invoice({
          state: 'STATUTORY_PENDING',
          number: 'INV/26-27/0002',
          registration: { status: 'UNKNOWN', irn: null, acknowledgementNo: null },
        }),
      ),
    );
    renderAt(`/invoices/${ID}`, 'VIEWER');
    expect(await screen.findByText('Registering with IRP')).toBeTruthy();
    expect(screen.getByText('IRP result unknown')).toBeTruthy();
    expect(screen.getByText(/checked before any retry/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Download PDF/ })).toBeNull();
  });

  it('downloads a ready PDF through a short-lived link', async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal('location', {
      href: window.location.href,
      origin: window.location.origin,
      assign,
    });
    const calls = mockApi((path) =>
      path.startsWith('/documents/')
        ? ok({ url: '/api/v1/files/signed-token', expiresAt: T0 })
        : ok(
            invoice({
              state: 'ISSUED',
              number: 'INV/26-27/0001',
              pdf: { documentId: LINE, generation: 1, status: 'READY' },
            }),
          ),
    );
    renderAt(`/invoices/${ID}`, 'VIEWER');
    await user.click(await screen.findByRole('button', { name: 'Download PDF' }));
    await waitFor(() => {
      expect(assign).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/files\/signed-token$/));
    });
    expect(calls.find((c) => c.path === `/documents/${LINE}/link`)?.method).toBe('POST');
    expect(screen.queryByRole('button', { name: 'Cancel invoice' })).toBeNull(); // viewers cannot cancel
  });
});
