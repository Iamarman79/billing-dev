import { expect, test } from '@playwright/test';

test('the production build runs under the production CSP with no console errors', async ({
  page,
}) => {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));

  const res = await page.goto('/login');
  const headers = res?.headers() ?? {};
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('no-referrer');

  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  await page.goto('/system-status');
  await expect(page.getByRole('heading', { level: 1, name: 'System status' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('production builds have no test sign-in: every protected page goes to sign-in', async ({
  page,
}) => {
  await page.goto('/login');
  // Either the real sign-in form (Supabase configured) or the "not configured" notice.
  await expect(
    page
      .getByRole('button', { name: 'Sign in' })
      .or(page.getByText('Sign-in is not available yet')),
  ).toBeVisible();
  await expect(page.getByText(/sign in as a test user/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Administrator' })).toHaveCount(0);
  for (const path of ['/dashboard', '/invoices', '/settings/company', '/dev/components']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login\?next=/);
  }
});
