// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReauthProvider } from '../src/app/reauth.js';
import { SessionProvider, fixtureSession } from '../src/app/session.js';
import { TaxRulesCard } from '../src/pages/settings/tax-rules-card.js';

/** Settings → Exempt and VAT tax rules (owner decision 2026-12-07). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const RULE = {
  id: '6a1f0c2e-1b2c-4d3e-8f4a-5b6c7d8e9f01',
  key: 'EXPORT-EXEMPT',
  version: 1,
  jurisdiction: 'FOREIGN',
  treatment: 'OUT_OF_SCOPE',
  summary: 'No tax',
  status: 'APPROVED',
  effectiveFrom: '2026-04-01',
  effectiveTo: null,
  reason: 'Outside GST scope',
  editable: true,
};
const GST = {
  ...RULE,
  id: '6a1f0c2e-1b2c-4d3e-8f4a-5b6c7d8e9f02',
  key: 'GST-18',
  jurisdiction: 'IN_GST',
  treatment: 'TAXABLE',
  summary: 'CGST 9% + SGST 9%',
  editable: false,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Exempt and VAT tax rules', () => {
  it('lists added rules (not GST), adds a VAT rule and retires one', async () => {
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
        const body =
          method === 'GET'
            ? { data: [RULE, GST], nextCursor: null, requestId: REQ }
            : {
                data: path.endsWith('/retire')
                  ? { ...RULE, status: 'RETIRED', editable: false }
                  : RULE,
                requestId: REQ,
              };
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: method === 'POST' && !path.endsWith('/retire') ? 201 : 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SessionProvider initial={fixtureSession('ADMIN')}>
          <ReauthProvider>
            <TaxRulesCard />
          </ReauthProvider>
        </SessionProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('EXPORT-EXEMPT')).toBeTruthy();
    expect(screen.queryByText('GST-18')).toBeNull();
    await user.type(screen.getByLabelText(/^Name/), 'UK VAT 20');
    await user.type(screen.getByLabelText(/^Rate/), '20');
    await user.type(screen.getByLabelText(/^Why this rule applies/), 'UK client');
    await user.click(screen.getByRole('button', { name: 'Add tax rule' }));
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
        kind: 'FOREIGN_VAT',
        name: 'UK VAT 20',
        rate: '20',
        reason: 'UK client',
      });
    });
    await user.click(screen.getByRole('button', { name: 'Retire' }));
    await waitFor(() => {
      expect(calls.some((c) => c.path === `/settings/tax-rules/${RULE.id}/retire`)).toBe(true);
    });
    // Exempt rules ask for no rate.
    await user.selectOptions(screen.getByLabelText('Type'), 'EXEMPT_NON_GST');
    expect(screen.queryByLabelText(/^Rate/)).toBeNull();
  });
});
