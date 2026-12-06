// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReauthProvider } from '../src/app/reauth.js';
import { buildRoutes } from '../src/app/router.js';
import { SessionProvider, fixtureSession } from '../src/app/session.js';

/** S-17 Invoice template: live preview in a sandboxed frame; save sends the design. */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const BRANDING = {
  version: null,
  accentColor: '#1d4ed8',
  logoDataUrl: null,
  footerText: null,
  showSacHsn: true,
  showTaxSummary: true,
  showBank: true,
  updatedAt: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Invoice template settings', () => {
  it('previews in a sandboxed frame and saves the chosen design', async () => {
    const user = userEvent.setup();
    const calls: { path: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        const path = input.slice(input.indexOf('/api/v1') + 7);
        const method = init?.method ?? 'GET';
        calls.push({
          path,
          method,
          body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
        });
        const data =
          path === '/settings/branding/preview'
            ? { html: '<p>PREVIEW</p>', templateVersion: 2 }
            : method === 'PUT'
              ? { ...BRANDING, version: 1, showBank: false, updatedAt: '2026-12-03T06:00:00.000Z' }
              : path === '/settings/readiness'
                ? { ready: true, blockers: [] }
                : BRANDING;
        return Promise.resolve(
          new Response(JSON.stringify({ data, requestId: REQ }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );
    const router = createMemoryRouter(buildRoutes('mvp'), {
      initialEntries: ['/settings/template'],
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SessionProvider initial={fixtureSession('ADMIN')}>
          <ReauthProvider>
            <RouterProvider router={router} />
          </ReauthProvider>
        </SessionProvider>
      </QueryClientProvider>,
    );
    const frame = await screen.findByTitle('Invoice template preview');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toBe('<p>PREVIEW</p>');
    await user.click(screen.getByRole('checkbox', { name: 'Bank / payment details' }));
    await user.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        accentColor: '#1d4ed8',
        logoDataUrl: null,
        footerText: '',
        showSacHsn: true,
        showTaxSummary: true,
        showBank: false,
      });
    });
  });
});
