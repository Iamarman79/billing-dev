import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, signInAs } from './helpers.js';

/** MVP routes an administrator can open (S-03–S-17 placeholders in the default scope). */
const ADMIN_ROUTES = [
  '/dashboard',
  '/invoices',
  '/invoices/new',
  '/invoices/00000000-0000-4000-8000-000000000001',
  '/invoices/00000000-0000-4000-8000-000000000001/edit',
  '/invoices/00000000-0000-4000-8000-000000000001/review',
  '/payments',
  '/clients',
  '/services',
  '/team',
  '/audit',
  '/settings/company',
  '/settings/tax',
  '/settings/numbering',
];

test.describe('public entry screens', () => {
  for (const path of ['/login', '/invite', '/recover', '/system-status']) {
    test(`${path}: accessible and reflows`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page);
    });
  }
});

test.describe('protected screens (administrator)', () => {
  for (const path of ADMIN_ROUTES) {
    test(`${path}: accessible, reflows, no invented amounts`, async ({ page }) => {
      await signInAs(page, 'Administrator', path);
      await expect(page).toHaveURL(new RegExp(`${path.replaceAll('/', '\\/')}$`));
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expectNoHorizontalScroll(page);
      await expectNoAxeViolations(page);
      await expect(page.getByRole('main')).not.toContainText(/[₹$€£¥]\s?\d/);
    });
  }
});

test('a viewer is denied an admin screen without seeing its content', async ({ page }) => {
  await signInAs(page, 'Viewer', '/settings/company');
  await expect(page.getByRole('heading', { level: 1, name: 'Access denied' })).toBeVisible();
  await expect(page.getByText('Legal entity, registrations')).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test('signing out returns to sign-in and protects pages again', async ({ page }) => {
  await signInAs(page, 'Finance', '/payments');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/payments');
  await expect(page).toHaveURL(/\/login\?next=%2Fpayments$/);
});
