// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReauthProvider } from '../src/app/reauth.js';
import { SessionProvider, fixtureSession } from '../src/app/session.js';
import { UploadedTemplatesCard } from '../src/pages/settings/uploaded-templates-card.js';

/** Settings → Your own invoice template (owner decision 2026-12-08). */
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const T = {
  id: '6a1f0c2e-1b2c-4d3e-8f4a-5b6c7d8e9f01',
  version: 1,
  name: 'Company design',
  format: 'HTML',
  lineSlots: null,
  active: false,
  uploadedAt: '2026-12-08T06:00:00.000Z',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(previewFails: boolean) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const path = input.slice(input.indexOf('/api/v1') + 7);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ path, method, body });
      const json = (status: number, payload: unknown) =>
        Promise.resolve(
          new Response(JSON.stringify(payload), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      if (path === '/settings/templates/preview')
        return previewFails
          ? json(422, {
              error: {
                code: 'VALIDATION_FAILED',
                message: 'Invalid',
                fields: [
                  {
                    path: 'body.source',
                    code: 'invalid_template',
                    message: 'Not allowed: scripts.',
                  },
                  {
                    path: 'body.source',
                    code: 'invalid_template',
                    message: 'Unknown placeholder {{x}}.',
                  },
                ],
              },
              requestId: REQ,
            })
          : json(200, { data: { html: '<p>INV-1</p>', templateVersion: 0 }, requestId: REQ });
      if (path === '/settings/templates' && method === 'POST')
        return json(201, { data: { activeId: null, templates: [T] }, requestId: REQ });
      if (path === '/settings/templates/activate')
        return json(200, {
          data: { activeId: T.id, templates: [{ ...T, active: true }] },
          requestId: REQ,
        });
      return json(200, { data: { activeId: null, templates: [T] }, requestId: REQ });
    }),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SessionProvider initial={fixtureSession('ADMIN')}>
        <ReauthProvider>
          <UploadedTemplatesCard />
        </ReauthProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return calls;
}
const file = (name: string, text: string) => new File([text], name, { type: '' });

describe('Uploaded invoice templates', () => {
  it('previews an HTML file, then saves and uses it for new invoices', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const calls = setup(false);
    expect(await screen.findByText('Company design')).toBeTruthy();
    expect(screen.getByText('In use')).toBeTruthy(); // the built-in template
    const src = '<html><body>{{#each lines}}{{amount}}{{/each}}</body></html>';
    await user.upload(screen.getByLabelText(/^Template file/), file('my-invoice.html', src));
    expect(await screen.findByTitle('Uploaded template preview')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Template name/).value).toBe('my-invoice');
    await user.click(screen.getByRole('button', { name: 'Save and use for new invoices' }));
    await waitFor(() => {
      expect(calls.find((c) => c.path === '/settings/templates/activate')?.body).toEqual({
        templateId: T.id,
      });
    });
    expect(
      calls.find((c) => c.path === '/settings/templates' && c.method === 'POST')?.body,
    ).toEqual({
      name: 'my-invoice',
      format: 'HTML',
      source: src,
    });
  });

  it('lists every problem and refuses other file types', async () => {
    const user = userEvent.setup({ applyAccept: false });
    setup(true);
    await screen.findByText('Company design');
    await user.upload(
      screen.getByLabelText(/^Template file/),
      file('t.svg', '<svg><script/></svg>'),
    );
    expect(await screen.findByText('Not allowed: scripts.')).toBeTruthy();
    expect(screen.getByText('Unknown placeholder {{x}}.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save and use for new invoices' })).toBeNull();
    await user.upload(
      screen.getByLabelText(/^Template file/),
      file('t.tex', '\\documentclass{article}'),
    );
    expect(await screen.findByText(/LaTeX templates are not available yet/)).toBeTruthy();
    await user.upload(screen.getByLabelText(/^Template file/), file('logo.png', 'x'));
    expect(await screen.findByText('Choose an .html or .svg file.')).toBeTruthy();
  });
});
