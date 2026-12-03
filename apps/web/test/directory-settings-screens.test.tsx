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
import { ClientPicker } from '../src/components/pickers/record-pickers.js';
import { formatMoney } from '../src/lib/format.js';
import { withClientId } from '../src/pages/clients/client-detail-page.js';
import { safeReturnTo } from '../src/pages/clients/clients-page.js';
import { previewNumber } from '../src/pages/settings/numbering-settings-page.js';

/** IMP-10 screens: S-04 clients, S-05 services, S-17 settings (SR-02, SR-03; UX-01/04/13). */

const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const T0 = '2026-12-02T10:00:00.000Z';
const CLIENT_ID = '00000000-0000-4000-8000-0000000000c1';
const ok = (data: unknown, status = 200) => ({ status, body: { data, requestId: REQ } });
const page = (data: unknown[]) => ({
  status: 200,
  body: { data, nextCursor: null, requestId: REQ },
});
const error = (status: number, code: string, message: string, fields: unknown[] = []) => ({
  status,
  body: { error: { code, message, fields }, requestId: REQ },
});

const SUMMARY = {
  id: CLIENT_ID,
  name: 'Acme Synthetic',
  country: 'IN',
  taxStatus: 'REGISTERED',
  taxId: '27AAPFU0939F1ZV',
  defaultCurrency: 'INR',
  defaultTermsDays: 15,
  archived: false,
  revision: 3,
};
const DETAIL = {
  ...SUMMARY,
  legalName: null,
  notes: null,
  archiveReason: null,
  createdAt: T0,
  updatedAt: T0,
  contacts: [],
  addresses: [],
};
const CURRENCIES = [
  { code: 'INR', name: 'Indian rupee', minorUnits: 2, enabled: true },
  { code: 'USD', name: 'US dollar', minorUnits: 2, enabled: true },
];

type Handler = (url: string, method: string, body: unknown) => { status: number; body: unknown };
interface Call {
  path: string;
  method: string;
  body: unknown;
}

function mockApi(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const path = input.slice(input.indexOf('/api/v1') + 7);
      const method = init?.method ?? 'GET';
      calls.push({ path, method, body });
      const res = path === '/currencies' ? ok(CURRENCIES) : handler(path, method, body);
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

function providers(role: Role, children: React.ReactNode) {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SessionProvider initial={fixtureSession(role)}>
        <ReauthProvider>{children}</ReauthProvider>
      </SessionProvider>
    </QueryClientProvider>
  );
}

function renderAt(path: string, role: Role = 'ADMIN') {
  const router = createMemoryRouter(buildRoutes('mvp'), { initialEntries: [path] });
  render(providers(role, <RouterProvider router={router} />));
  return router;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Clients (S-04)', () => {
  it('lists active clients by default; viewers cannot create', async () => {
    const calls = mockApi(() => page([SUMMARY]));
    renderAt('/clients', 'VIEWER');
    const table = await screen.findByRole('region', { name: 'Clients table' });
    expect(within(table).getByRole('link', { name: 'Acme Synthetic' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New client' })).toBeNull();
    expect(calls[0]?.path).toBe('/clients?status=active&limit=25');
  });

  it('searches and shows archived clients only when asked', async () => {
    const user = userEvent.setup();
    const calls = mockApi(() => page([]));
    renderAt('/clients', 'STAFF');
    await screen.findByText('No clients yet');
    await user.type(screen.getByRole('searchbox', { name: /Search/ }), 'acme');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('No clients match your search');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'archived');
    await waitFor(() => {
      expect(calls.at(-1)?.path).toBe('/clients?status=archived&limit=25&search=acme');
    });
  });

  it('catches a mistyped GSTIN before saving, then creates and warns about duplicates', async () => {
    const user = userEvent.setup();
    const calls = mockApi((path, method) => {
      if (method === 'POST')
        return ok(
          {
            client: DETAIL,
            possibleDuplicates: [
              {
                id: '00000000-0000-4000-8000-0000000000c0',
                name: 'ACME synthetic',
                archived: true,
              },
            ],
          },
          201,
        );
      if (path === `/clients/${CLIENT_ID}`) return ok(DETAIL);
      return page([]);
    });
    renderAt('/clients', 'STAFF');
    await user.click(await screen.findByRole('button', { name: 'New client' }));
    const dialog = await screen.findByRole('dialog', { name: 'New client' });
    await user.type(within(dialog).getByRole('textbox', { name: /Client name/ }), 'Acme Synthetic');
    const gstin = within(dialog).getByRole('textbox', { name: /GSTIN/ });
    await user.type(gstin, '27AAPFU0939F1ZW');
    expect(within(dialog).getByText(/typo/)).toBeTruthy();
    expect(gstin.getAttribute('aria-invalid')).toBe('true');
    await user.clear(gstin);
    await user.type(gstin, '27aapfu0939f1zv');
    await user.click(within(dialog).getByRole('button', { name: 'Create client' }));

    expect(await screen.findByText('A client with the same name already exists')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'ACME synthetic (archived)' })).toBeTruthy();
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.body).toEqual({
      name: 'Acme Synthetic',
      country: 'IN',
      taxStatus: 'REGISTERED',
      taxId: '27AAPFU0939F1ZV',
      defaultCurrency: 'INR',
      defaultTermsDays: 15,
    });
  });

  it('shows server field errors next to the field', async () => {
    const user = userEvent.setup();
    mockApi((_p, method) =>
      method === 'POST'
        ? error(422, 'VALIDATION_FAILED', 'Check the highlighted fields', [
            { path: 'body.defaultTermsDays', code: 'too_big', message: 'At most 365 days' },
          ])
        : page([]),
    );
    renderAt('/clients', 'STAFF');
    await user.click(await screen.findByRole('button', { name: 'New client' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Client name/ }), 'X');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Tax status' }),
      'UNREGISTERED',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Create client' }));
    expect(await within(dialog).findByText('At most 365 days')).toBeTruthy();
  });
});

describe('Client details (S-04)', () => {
  it('archives with a reason and the current revision', async () => {
    const user = userEvent.setup();
    const calls = mockApi((_p, method) =>
      method === 'POST'
        ? ok({ ...DETAIL, archived: true, archiveReason: 'Gone', revision: 4 })
        : ok(DETAIL),
    );
    renderAt(`/clients/${CLIENT_ID}`, 'STAFF');
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Acme Synthetic?' });
    const submit = within(dialog).getByRole('button', { name: 'Archive Acme Synthetic' });
    expect((submit as HTMLButtonElement).disabled).toBe(true); // reason required
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'No longer a client');
    await user.click(submit);
    await screen.findByText('Acme Synthetic archived.');
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      path: `/clients/${CLIENT_ID}/archive`,
      method: 'POST',
      body: { reason: 'No longer a client', expectedRevision: 3 },
    });
  });

  it('explains a concurrent edit and reloads the latest version', async () => {
    const user = userEvent.setup();
    const calls = mockApi((_p, method) =>
      method === 'POST' ? error(409, 'REVISION_CONFLICT', 'Changed by someone else') : ok(DETAIL),
    );
    renderAt(`/clients/${CLIENT_ID}`, 'STAFF');
    await user.click(await screen.findByRole('button', { name: 'Add contact' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add contact' });
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Priya');
    await user.click(within(dialog).getByRole('button', { name: 'Save contact' }));
    expect(await within(dialog).findByText(/Someone else changed this/)).toBeTruthy();
    await waitFor(() => {
      expect(
        calls.filter((c) => c.path === `/clients/${CLIENT_ID}` && c.method === 'GET').length,
      ).toBe(2);
    });
  });

  it('hands the chosen client back to the draft, but never an archived one', async () => {
    mockApi(() => ok(DETAIL));
    renderAt(`/clients/${CLIENT_ID}?returnTo=${encodeURIComponent('/invoices/new')}`, 'STAFF');
    const back = await screen.findByRole('link', {
      name: 'Back to your draft with Acme Synthetic',
    });
    expect(back.getAttribute('href')).toBe(`/invoices/new?clientId=${CLIENT_ID}`);
    cleanup();
    mockApi(() => ok({ ...DETAIL, archived: true, archiveReason: 'Gone' }));
    renderAt(`/clients/${CLIENT_ID}?returnTo=${encodeURIComponent('/invoices/new')}`, 'STAFF');
    expect(await screen.findByText('Archived clients can’t be used on a new draft')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Back to your draft with/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
  });

  it('only returns to internal paths, keeping their query', () => {
    expect(safeReturnTo('//evil.example/x')).toBeNull();
    expect(safeReturnTo('https://evil.example')).toBeNull();
    expect(safeReturnTo('/\\evil')).toBeNull();
    expect(safeReturnTo('/invoices/new')).toBe('/invoices/new');
    expect(withClientId('/invoices/abc/edit?step=2', 'x')).toBe(
      '/invoices/abc/edit?step=2&clientId=x',
    );
  });
});

describe('development test users', () => {
  it('explain plainly why real data is refused', async () => {
    mockApi(() => error(401, 'AUTH_REQUIRED', 'Authentication is required.'));
    renderAt('/clients', 'ADMIN');
    expect(await screen.findByText(/You are using a development test user/)).toBeTruthy();
    expect(screen.queryByText('Authentication is required.')).toBeNull();
  });
});

describe('Services (S-05)', () => {
  const SERVICE = {
    id: '00000000-0000-4000-8000-0000000000a1',
    categoryId: null,
    categoryName: null,
    name: 'Logo design',
    description: 'Brand mark',
    sacHsn: '998391',
    unit: 'SERVICE',
    defaultPrice: '10000.123456',
    currency: 'INR',
    archived: false,
    revision: 1,
  };

  it('shows prices exactly and blocks malformed amounts', async () => {
    const user = userEvent.setup();
    mockApi((path) => (path.startsWith('/service-categories') ? ok([]) : page([SERVICE])));
    renderAt('/services', 'STAFF');
    expect(await screen.findByText(formatMoney('10000.123456', 'INR'))).toBeTruthy();
    expect(formatMoney('10000.123456', 'INR')).toContain('10,000.123456');
    await user.click(screen.getByRole('button', { name: 'New service' }));
    const dialog = await screen.findByRole('dialog', { name: 'New service' });
    await user.type(within(dialog).getByRole('textbox', { name: /^Name/ }), 'Audit');
    await user.type(within(dialog).getByRole('textbox', { name: /Default price/ }), '1,500');
    expect(within(dialog).getByText(/no commas/)).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Save service' }).disabled,
    ).toBe(true);
  });

  it('viewers see the catalogue without edit controls', async () => {
    mockApi((path) => (path.startsWith('/service-categories') ? ok([]) : page([SERVICE])));
    renderAt('/services', 'VIEWER');
    await screen.findByText('Logo design');
    expect(screen.queryByRole('button', { name: /New service|Edit|Archive/ })).toBeNull();
  });
});

describe('Settings (S-17)', () => {
  const READY_BLOCKED = {
    ready: false,
    blockers: [
      {
        code: 'no_approved_registration',
        message: 'Approve a tax registration that is valid today.',
        fixAt: '/settings/tax',
      },
    ],
  };
  const COMPANY = {
    timezone: 'Asia/Kolkata',
    baseCurrency: 'INR',
    revision: 1,
    current: null,
    draft: null,
  };

  it('lists what blocks issuing invoices with a link to fix it', async () => {
    mockApi((path) =>
      path === '/settings/readiness'
        ? ok(READY_BLOCKED)
        : path === '/settings/company'
          ? ok(COMPANY)
          : ok([]),
    );
    renderAt('/settings/company');
    expect(await screen.findByText('Invoices can’t be issued yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Fix this' }).getAttribute('href')).toBe(
      '/settings/tax',
    );
    expect(screen.getByText('Not published yet.')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeTruthy();
  });

  it('adds a GST registration with the state code taken from the GSTIN', async () => {
    const user = userEvent.setup();
    const calls = mockApi((path, method) => {
      if (method === 'POST')
        return ok(
          {
            id: '00000000-0000-4000-8000-0000000000b1',
            registrationKey: 'MAHARASHTRA',
            label: 'Maharashtra',
            jurisdiction: 'IN_GST',
            taxId: '27AAPFU0939F1ZV',
            stateCode: '27',
            country: 'IN',
            status: 'DRAFT',
            validFrom: '2026-04-01',
            validTo: null,
            revision: 1,
          },
          201,
        );
      if (path === '/settings/readiness') return ok(READY_BLOCKED);
      if (path === '/settings/company') return ok(COMPANY);
      if (path === '/settings/currencies') return ok(CURRENCIES);
      return ok([]);
    });
    renderAt('/settings/tax');
    await user.click(await screen.findByRole('button', { name: 'Add registration' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add tax registration' });
    await user.type(within(dialog).getByRole('textbox', { name: /^Name/ }), 'Maharashtra');
    await user.type(within(dialog).getByRole('textbox', { name: /GSTIN/ }), '27AAPFU0939F1ZV');
    expect(within(dialog).getByText('State code 27 is taken from the GSTIN.')).toBeTruthy();
    const from = within(dialog).getByLabelText(/Valid from/);
    await user.clear(from);
    await user.type(from, '2026-04-01');
    await user.click(within(dialog).getByRole('button', { name: 'Save as draft' }));
    await screen.findByText('Maharashtra saved as a draft.');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      registrationKey: 'MAHARASHTRA',
      label: 'Maharashtra',
      jurisdiction: 'IN_GST',
      taxId: '27AAPFU0939F1ZV',
      stateCode: '27',
      country: 'IN',
      validFrom: '2026-04-01',
    });
  });

  it('cannot disable the base currency', async () => {
    mockApi((path) =>
      path === '/settings/company'
        ? ok(COMPANY)
        : path === '/settings/currencies'
          ? ok(CURRENCIES)
          : path === '/settings/readiness'
            ? ok(READY_BLOCKED)
            : ok([]),
    );
    renderAt('/settings/tax');
    expect(await screen.findByRole('button', { name: 'Disable USD' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Disable INR' })).toBeNull();
  });

  it('previews numbers and enforces the GST 16-character rule', () => {
    expect(previewNumber('INV/26-27/', 4, 5)).toEqual({ next: 'INV/26-27/0005', problem: null });
    expect(previewNumber('INVOICE/26-27/', 4, 1).problem).toMatch(/at most 16/);
    expect(previewNumber('INV 26', 4, 1).problem).toMatch(/Only letters/);
  });

  it('never lets the next number move backwards', async () => {
    const user = userEvent.setup();
    const SEQ = {
      id: '00000000-0000-4000-8000-0000000000d1',
      registrationId: '00000000-0000-4000-8000-0000000000b1',
      registrationLabel: 'Maharashtra',
      documentType: 'INVOICE',
      financialYear: '2026-27',
      prefix: 'INV/',
      padding: 4,
      nextValue: 42,
      nextNumber: 'INV/0042',
      revision: 2,
    };
    mockApi((path) =>
      path === '/settings/sequences'
        ? ok([SEQ])
        : path === '/settings/readiness'
          ? ok({ ready: true, blockers: [] })
          : ok([]),
    );
    renderAt('/settings/numbering');
    await user.click(
      await screen.findByRole('button', { name: 'Edit Invoice 2026-27 Maharashtra' }),
    );
    const dialog = await screen.findByRole('dialog');
    const next = within(dialog).getByRole('spinbutton', { name: /Next number/ });
    await user.clear(next);
    await user.type(next, '41');
    expect(within(dialog).getByText(/Can’t go below 42/)).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Save sequence' }).disabled,
    ).toBe(true);
    await user.clear(next);
    await user.type(next, '50');
    expect(within(dialog).getByText('INV/0050')).toBeTruthy();
  });

  it('is administrator-only', async () => {
    mockApi(() => ok([]));
    renderAt('/settings/company', 'FINANCE');
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Access denied');
  });
});

describe('Client picker (for invoice drafts)', () => {
  it('offers only active clients and can return to the draft to create one', async () => {
    const user = userEvent.setup();
    const calls = mockApi(() => page([SUMMARY]));
    const onSelect = vi.fn();
    const router = createMemoryRouter(
      [
        {
          path: '*',
          element: <ClientPicker selected={null} onSelect={onSelect} returnTo="/invoices/new" />,
        },
      ],
      { initialEntries: ['/invoices/new'] },
    );
    render(providers('STAFF', <RouterProvider router={router} />));
    await user.click(await screen.findByRole('button', { name: /Acme Synthetic/ }));
    expect(onSelect).toHaveBeenCalledWith(SUMMARY);
    expect(calls.every((c) => c.path.includes('status=active'))).toBe(true);
    expect(screen.getByRole('link', { name: 'Create a new client' }).getAttribute('href')).toBe(
      `/clients?new=1&returnTo=${encodeURIComponent('/invoices/new')}`,
    );
  });
});
