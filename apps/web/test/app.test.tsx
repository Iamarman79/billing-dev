// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRoutes, deliveredPaths } from '../src/app/router.js';
import {
  type Role,
  SCREENS,
  type ReleaseScope,
  canAccess,
  screensInScope,
} from '../src/app/screens.js';
import { ReauthProvider } from '../src/app/reauth.js';
import { SessionProvider, fixtureSession } from '../src/app/session.js';
import { safeNext } from '../src/pages/login-page.js';

function renderApp(path: string, role: Role | null, scope: ReleaseScope = 'mvp') {
  const router = createMemoryRouter(buildRoutes(scope), { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionProvider initial={role === null ? null : fixtureSession(role)}>
        <ReauthProvider>
          <RouterProvider router={router} />
        </ReauthProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  sessionStorage.clear();
  // The status card calls the API; tests have no server, so it reports unreachable.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new TypeError('offline'))),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Concrete URL for a route pattern. */
const urlFor = (path: string) => path.replace(':invoiceId', '00000000-0000-4000-8000-000000000001');

describe('route guard: session required', () => {
  it('redirects to sign-in and remembers where you were going', async () => {
    const router = renderApp('/invoices?status=DRAFT', null);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
    expect(new URLSearchParams(router.state.location.search).get('next')).toBe(
      '/invoices?status=DRAFT',
    );
    expect(screen.getByText('Sign-in is not available yet')).toBeTruthy();
  });

  it('unknown URLs also go to sign-in (no route discovery without a session)', async () => {
    const router = renderApp('/secret-admin-area', null);
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(router.state.location.pathname).toBe('/login');
  });

  it('development test users can sign in and land on the requested page', async () => {
    const user = userEvent.setup();
    const router = renderApp('/login?next=%2Fpayments', null);
    await user.click(await screen.findByRole('button', { name: 'Finance' }));
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Payments' });
    expect(router.state.location.pathname).toBe('/payments');
    // Focus lands on the new page title after signing in.
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(h1);
    });
  });

  it('only accepts same-app return paths (no open redirect)', () => {
    expect(safeNext('/invoices?x=1')).toBe('/invoices?x=1');
    for (const bad of [
      null,
      '//evil.example',
      'https://evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
    ]) {
      expect(safeNext(bad)).toBe('/dashboard');
    }
  });
});

describe('route guard: role gating for every S-01–S-17 route', () => {
  const protectedScreens = screensInScope('v1').filter((s) => s.access !== 'public');
  for (const target of protectedScreens) {
    for (const role of ['ADMIN', 'FINANCE', 'STAFF', 'VIEWER'] as const) {
      const allowed = canAccess(target, role);
      it(`${target.id} ${target.path} as ${role} → ${allowed ? 'shown' : 'access denied'}`, async () => {
        renderApp(urlFor(target.path), role, 'v1');
        const h1 = await screen.findByRole('heading', { level: 1 });
        if (allowed) {
          expect(h1.textContent).toBe(target.title);
          expect(screen.getAllByText(target.id).length).toBeGreaterThan(0);
        } else {
          expect(h1.textContent).toBe('Access denied');
          expect(screen.queryByText(target.summary)).toBeNull();
        }
      });
    }
  }
});

describe('release scope', () => {
  it('P1 routes do not exist in the MVP scope', async () => {
    renderApp('/reports', 'ADMIN', 'mvp');
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Page not found');
  });
});

describe('navigation', () => {
  function navLinks() {
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0];
    if (nav === undefined) throw new Error('no main navigation');
    return within(nav)
      .getAllByRole('link')
      .map((a) => a.textContent);
  }

  it('shows a viewer only what a viewer may open', async () => {
    renderApp('/dashboard', 'VIEWER');
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(navLinks()).toEqual(['Dashboard', 'Invoices', 'Clients', 'Services']);
  });

  it('shows an administrator the full MVP navigation and no P1 items', async () => {
    renderApp('/dashboard', 'ADMIN');
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(navLinks()).toEqual([
      'Dashboard',
      'Invoices',
      'Payments',
      'Clients',
      'Services',
      'Team',
      'Activity',
      'Settings',
    ]);
  });

  it('marks the current page for assistive technology', async () => {
    renderApp('/invoices', 'STAFF');
    await screen.findByRole('heading', { level: 1, name: 'Invoices' });
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0];
    expect(
      within(nav as HTMLElement)
        .getByRole('link', { name: 'Invoices' })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it('moves focus to the new page title after navigating', async () => {
    const user = userEvent.setup();
    renderApp('/dashboard', 'ADMIN');
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    const nav = screen.getAllByRole('navigation', { name: 'Main' })[0] as HTMLElement;
    await user.click(within(nav).getByRole('link', { name: 'Clients' }));
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Clients' });
    expect(document.activeElement).toBe(h1);
  });
});

describe('keyboard and structure', () => {
  it('the first Tab stop is the skip link to main content', async () => {
    const user = userEvent.setup();
    renderApp('/dashboard', 'FINANCE');
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await user.tab();
    expect(document.activeElement?.textContent).toBe('Skip to main content');
    expect(document.activeElement?.getAttribute('href')).toBe('#main');
    expect(document.getElementById('main')?.tagName).toBe('MAIN');
  });

  it('each page has exactly one H1', async () => {
    renderApp('/clients', 'STAFF');
    await screen.findByRole('heading', { level: 1, name: 'Clients' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('sign out ends the session and returns to sign-in', async () => {
    const user = userEvent.setup();
    const router = renderApp('/dashboard', 'ADMIN');
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(router.state.location.pathname).toBe('/login');
    // No "return to" page is kept for whoever signs in next.
    expect(router.state.location.search).toBe('');
  });
});

describe('no fake live totals', () => {
  it('the dashboard shows "Not available", never invented amounts', async () => {
    renderApp('/dashboard', 'FINANCE');
    const overview = await screen.findByRole('list', { name: 'Financial overview' });
    expect(within(overview).getAllByText('Not available')).toHaveLength(4);
    expect(overview.textContent).not.toMatch(/[₹$€£¥]|\d/);
  });

  it('no placeholder screen shows a number or currency amount', async () => {
    for (const target of screensInScope('v1').filter(
      (s) => s.access !== 'public' && s.id !== 'S-03' && !deliveredPaths.has(s.path),
    )) {
      renderApp(urlFor(target.path), 'ADMIN', 'v1');
      const main = await screen.findByRole('main');
      await screen.findByRole('heading', { level: 1, name: target.title });
      const text = main.textContent.replace(/S-\d{2}|IMP-\d{2}|P1|v1|S-\d{2}/g, '');
      expect(text, target.path).not.toMatch(/[₹$€£¥]|\d/);
      cleanup();
    }
  });
});

describe('inventory sanity', () => {
  it('every routed screen is reachable for at least one role', () => {
    for (const s of SCREENS) {
      expect(s.access === 'public' || s.access.length > 0).toBe(true);
    }
  });
});
