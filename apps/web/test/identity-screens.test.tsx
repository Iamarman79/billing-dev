// @vitest-environment jsdom
import { Me, dataEnvelope } from '@billing/validation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReauthProvider } from '../src/app/reauth.js';
import { buildRoutes } from '../src/app/router.js';
import { SessionProvider, fixtureSession } from '../src/app/session.js';
import { ApiRequestError, apiRequest } from '../src/lib/api.js';

const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ME = fixtureSession('ADMIN').user.id;
const T0 = '2026-12-02T10:00:00.000Z';

const TEAM = {
  members: [
    {
      id: '00000000-0000-4000-8000-000000000001',
      email: 'admin@test.invalid',
      displayName: 'Ada Admin',
      role: 'ADMIN',
      status: 'ACTIVE',
      authzVersion: 1,
      createdAt: T0,
      lastSeenAt: T0,
    },
    {
      id: '00000000-0000-4000-8000-000000000002',
      email: 'sam@test.invalid',
      displayName: 'Sam Staff',
      role: 'STAFF',
      status: 'ACTIVE',
      authzVersion: 3,
      createdAt: T0,
      lastSeenAt: null,
    },
    {
      id: '00000000-0000-4000-8000-000000000003',
      email: 'old@test.invalid',
      displayName: 'Old Viewer',
      role: 'VIEWER',
      status: 'DISABLED',
      authzVersion: 2,
      createdAt: T0,
      lastSeenAt: null,
    },
  ],
  invitations: [
    {
      id: '00000000-0000-4000-8000-0000000000a1',
      email: 'new@test.invalid',
      displayName: null,
      role: 'FINANCE',
      status: 'PENDING',
      sent: false,
      expiresAt: T0,
      createdAt: T0,
    },
  ],
};

type Handler = (url: string, init: RequestInit | undefined) => { status: number; body: unknown };

function mockApi(handler: Handler) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url: input, method: init?.method ?? 'GET', body });
      const res = handler(input, init);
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

function renderAt(path: string) {
  // The "current user" is the first member, so self-actions are hidden for them.
  const session = {
    ...fixtureSession('ADMIN'),
    user: { ...fixtureSession('ADMIN').user, id: TEAM.members[0]?.id ?? ME },
  };
  const router = createMemoryRouter(buildRoutes('mvp'), { initialEntries: [path] });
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
}

const error = (status: number, code: string, message: string, fields: unknown[] = []) => ({
  status,
  body: { error: { code, message, fields }, requestId: REQ },
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Team screen (S-15)', () => {
  it('lists members and invitations with only the allowed actions', async () => {
    mockApi(() => ({ status: 200, body: { data: TEAM, requestId: REQ } }));
    renderAt('/team');
    const table = await screen.findByRole('region', { name: 'Members table' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    // You cannot deactivate yourself or reset your own two-step verification.
    expect(within(rows[0] as HTMLElement).queryByRole('button', { name: 'Deactivate' })).toBeNull();
    expect(
      within(rows[0] as HTMLElement).queryByRole('button', { name: 'Reset two-step' }),
    ).toBeNull();
    expect(within(rows[1] as HTMLElement).getByRole('button', { name: 'Deactivate' })).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByRole('button', { name: 'Reactivate' })).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText('Deactivated')).toBeTruthy();
    expect(screen.getByText('Email not sent')).toBeTruthy();
  });

  it('sends an invitation with the chosen role', async () => {
    const user = userEvent.setup();
    const calls = mockApi((url, init) =>
      init?.method === 'POST'
        ? {
            status: 201,
            body: {
              data: { ...TEAM.invitations[0], email: 'fin@test.invalid', sent: true },
              requestId: REQ,
            },
          }
        : { status: 200, body: { data: TEAM, requestId: REQ } },
    );
    renderAt('/team');
    await user.click(await screen.findByRole('button', { name: 'Invite person' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite a person' });
    await user.type(within(dialog).getByLabelText(/Work email/), 'Fin@Test.invalid');
    await user.selectOptions(within(dialog).getByLabelText('Role'), 'FINANCE');
    expect(within(dialog).getByText(/must set up two-step verification/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('Invitation sent to fin@test.invalid.')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({
      url: '/api/v1/team/invitations',
      body: { email: 'Fin@Test.invalid', roleCode: 'FINANCE' },
    });
  });

  it('asks the user to confirm their identity when the server requires a recent sign-in', async () => {
    const user = userEvent.setup();
    mockApi((_url, init) =>
      init?.method === 'POST'
        ? error(403, 'REAUTHENTICATION_REQUIRED', 'Please confirm your identity again to continue.')
        : { status: 200, body: { data: TEAM, requestId: REQ } },
    );
    renderAt('/team');
    const table = await screen.findByRole('region', { name: 'Members table' });
    await user.click(
      within(table).getAllByRole('button', { name: 'Deactivate' })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog', { name: /Deactivate Sam Staff/ });
    await user.type(within(dialog).getByLabelText(/Reason/), 'Left the company');
    await user.click(within(dialog).getByRole('button', { name: 'Deactivate Sam Staff' }));
    const confirm = await screen.findByRole('dialog', { name: 'Confirm it’s you' });
    expect(within(confirm).getByLabelText(/Password/)).toBeTruthy();
    // Cancelling changes nothing and says so.
    await user.click(within(confirm).getByRole('button', { name: 'Close' }));
    expect(await screen.findByText('Confirmation cancelled. Nothing was changed.')).toBeTruthy();
  });

  it('explains the last-administrator rule with a support reference', async () => {
    const user = userEvent.setup();
    mockApi((_url, init) =>
      init?.method === 'PATCH'
        ? error(409, 'LAST_ADMIN_PROTECTED', 'At least one active administrator must remain.')
        : { status: 200, body: { data: TEAM, requestId: REQ } },
    );
    renderAt('/team');
    const table = await screen.findByRole('region', { name: 'Members table' });
    await user.click(
      within(table).getAllByRole('button', { name: 'Change role' })[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('New role'), 'VIEWER');
    await user.click(within(dialog).getByRole('button', { name: 'Change role' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('At least one active administrator must remain.');
    expect(alert.textContent).toContain(REQ);
  });
});

describe('Activity screen (S-16)', () => {
  const event = (id: string, action: string, outcome: string) => ({
    id,
    eventAt: T0,
    actor: { id: TEAM.members[0]?.id, displayName: 'Ada Admin', email: 'admin@test.invalid' },
    actorKind: 'USER',
    action,
    entityType: 'user',
    entityId: null,
    outcome,
    requestId: REQ,
    summary: { from: 'STAFF', to: 'FINANCE' },
  });

  it('shows plain-language events and loads more with the server cursor', async () => {
    const user = userEvent.setup();
    const calls = mockApi((url) =>
      url.includes('cursor=')
        ? {
            status: 200,
            body: {
              data: [event('00000000-0000-4000-8000-0000000000e2', 'access.denied', 'DENIED')],
              nextCursor: null,
              requestId: REQ,
            },
          }
        : {
            status: 200,
            body: {
              data: [event('00000000-0000-4000-8000-0000000000e1', 'team.role_changed', 'SUCCESS')],
              nextCursor: 'opaque-cursor',
              requestId: REQ,
            },
          },
    );
    renderAt('/audit');
    // ("Role changed" is also a filter option, so wait for the table row itself.)
    expect(await screen.findByText('from: STAFF · to: FINANCE')).toBeTruthy();
    expect(screen.getByText('Role changed', { selector: 'p' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Access denied', { selector: 'p' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(calls[1]?.url).toContain('cursor=opaque-cursor');
  });
});

describe('API client', () => {
  it('turns error envelopes into typed errors and never trusts malformed data', async () => {
    mockApi(() => error(403, 'MFA_REQUIRED', 'Two-step verification is required for your role.'));
    const failure = await apiRequest('/me', { token: 't', schema: dataEnvelope(Me) }).catch(
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(ApiRequestError);
    expect(failure).toMatchObject({ status: 403, code: 'MFA_REQUIRED', requestId: REQ });
    cleanup();
    vi.unstubAllGlobals();
    mockApi(() => ({ status: 200, body: { data: { role: 'SUPERUSER' }, requestId: REQ } }));
    await expect(apiRequest('/me', { token: 't', schema: dataEnvelope(Me) })).rejects.toMatchObject(
      { code: 'BAD_RESPONSE' },
    );
  });

  it('sends the bearer token only when there is one', async () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((_u: string, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('authorization'));
        return Promise.resolve(new Response('{}', { status: 500 }));
      }),
    );
    await apiRequest('/x', { token: 'abc', schema: dataEnvelope(Me) }).catch(() => undefined);
    await apiRequest('/x', { token: null, schema: dataEnvelope(Me) }).catch(() => undefined);
    await waitFor(() => {
      expect(seen).toEqual(['Bearer abc', null]);
    });
  });
});

describe('session ends when the API stops accepting it', () => {
  it('a 401 from the API signs a real user out (deactivated or expired)', async () => {
    mockApi(() => error(401, 'AUTH_REQUIRED', 'Authentication is required.'));
    const real = { ...fixtureSession('ADMIN'), kind: 'authenticated' as const };
    const router = createMemoryRouter(buildRoutes('mvp'), { initialEntries: ['/team'] });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SessionProvider initial={real}>
          <ReauthProvider>
            <RouterProvider router={router} />
          </ReauthProvider>
        </SessionProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(router.state.location.pathname).toBe('/login');
  });
});
