// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Sign-in accepts a pending invitation when the account existed before it (no invite email). */
vi.mock('../src/lib/supabase.js', () => ({
  AUTH_CONFIGURED: true,
  auth: { getSession: () => Promise.resolve({ data: { session: { access_token: 'token-123' } } }) },
}));

const { acceptPendingInvitation } = await import('../src/pages/login-page.js');
const REQ = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const ME = {
  user: {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'a@example.test',
    displayName: 'Arman',
  },
  role: 'ADMIN',
  permissions: [],
  mfa: { required: true, verified: false },
  authenticatedAt: '2026-12-03T06:00:00.000Z',
};

function respond(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }),
  );
  return calls;
}
const error = (code: string) => ({ error: { code, message: 'x', fields: [] }, requestId: REQ });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('accepting a pending invitation at sign-in', () => {
  it('accepts with the signed-in token and no name (the invitation name is used)', async () => {
    const calls = respond(200, { data: ME, requestId: REQ });
    expect(await acceptPendingInvitation()).toBe(true);
    expect(calls[0]?.url).toMatch(/\/api\/v1\/invitations\/accept$/);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.body).toBe('{}');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer token-123',
    );
  });

  it('reports "no invitation" so the generic no-access message is shown', async () => {
    respond(409, error('INVITATION_UNAVAILABLE'));
    expect(await acceptPendingInvitation()).toBe(false);
  });

  it('does not hide server failures', async () => {
    respond(503, error('UNAVAILABLE'));
    await expect(acceptPendingInvitation()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
